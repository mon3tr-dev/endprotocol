import type { ReactNode } from "react";
import clsx from "clsx";
import { useTranslation } from "react-i18next";
import { PageHeader } from "@/components/ui/page-header";
import { GlassButton, GlassCard, GlassChip, GlassMeter } from "@/components/ui/glass";
import {
  AccountIcon,
  BellIcon,
  BookmarkIcon,
  CalendarIcon,
  ChartIcon,
  CheckIcon,
  ClockIcon,
  FactoryIcon,
  GachaIcon,
  GamepadIcon,
  HeartIcon,
  HelpIcon,
  HomeIcon,
  MapIcon,
  MedalIcon,
  PlusIcon,
  SatelliteIcon,
  SearchIcon,
  SettingsIcon,
  StarIcon,
  SunIcon,
  UsersIcon,
} from "@/components/icons";
import { ChevronDownIcon } from "@/components/ui/app-icon";
import type { LauncherGame } from "@/stores/launcherGame";

export interface GuideSamplePageProps {
  mode?: "data" | "game" | "skland";
  pathname?: string;
  game?: LauncherGame;
}

/**
 * 蒙版引导期间的静态示例页。
 *
 * 不带任何 effect、service 或远程图片：每个例程都只是纯展示组件，
 * 避免引导切换页面时触发接口请求、轮询和列表渲染。
 */
export default function GuideSamplePage({
  mode = "data",
  pathname = "/",
  game = "endfield",
}: GuideSamplePageProps) {
  if (mode === "game") return <SampleGame game={game} />;
  if (mode === "skland") return <SampleCommunity />;

  switch (pathname) {
    case "/characters":
      return <SampleCharacters />;
    case "/medals":
      return <SampleMedals />;
    case "/attendance":
      return <SampleAttendance />;
    case "/gacha":
      return <SampleGacha />;
    case "/todo":
      return <SampleTodo />;
    case "/domain":
      return <SampleDomain />;
    case "/spaceship":
      return <SampleSpaceship />;
    case "/recruitment":
      return <SampleRecruitment />;
    case "/building":
      return <SampleBuilding />;
    case "/game-data":
      return <SampleGameData />;
    case "/account":
      return <SampleAccount />;
    case "/settings":
      return <SampleSettings />;
    case "/":
    default:
      return <SampleDashboard />;
  }
}

function SampleBadge() {
  const { t } = useTranslation();
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-primary/30 bg-primary/10 px-2.5 py-1 text-[11px] font-medium text-primary">
      <span className="h-1.5 w-1.5 rounded-full bg-primary" aria-hidden="true" />
      {t("oobe.sample.badge")}
    </span>
  );
}

function SampleNote() {
  const { t } = useTranslation();
  return (
    <div className="flex items-start gap-2 rounded-xl border border-separator/60 bg-content2/40 px-3 py-2 text-xs leading-relaxed text-muted">
      <CheckIcon size={14} className="mt-0.5 shrink-0 text-primary" />
      <span>{t("oobe.sample.note")}</span>
    </div>
  );
}

function SampleFrame({
  titleKey,
  descKey,
  actions,
  children,
  className,
}: {
  titleKey: string;
  descKey: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const { t } = useTranslation();
  return (
    <div className={clsx("mx-auto max-w-6xl space-y-5 pb-12", className)}>
      <PageHeader
        title={t(titleKey)}
        description={t(descKey)}
        actions={
          <>
            {actions}
            <SampleBadge />
          </>
        }
      />
      <SampleNote />
      {children}
    </div>
  );
}

function SampleMeter({ value }: { value: number }) {
  return (
    <GlassMeter aria-label={`${value}%`} value={value} className="w-full">
      <GlassMeter.Track>
        <GlassMeter.Fill />
      </GlassMeter.Track>
    </GlassMeter>
  );
}

function StatCard({
  icon,
  label,
  value,
  hint,
}: {
  icon: ReactNode;
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <GlassCard className="p-4">
      <div className="flex items-center gap-2 text-xs font-medium text-muted">
        <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-primary/10 text-primary">
          {icon}
        </span>
        <span className="truncate">{label}</span>
      </div>
      <div className="mt-3 text-2xl font-bold tracking-tight text-foreground">
        {value}
      </div>
      {hint ? <div className="mt-1 text-xs text-muted">{hint}</div> : null}
    </GlassCard>
  );
}

function SectionPills({ items, active = 0 }: { items: string[]; active?: number }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {items.map((label, i) => (
        <span
          key={label}
          className={clsx(
            "rounded-full border px-3 py-1.5 text-xs font-medium",
            i === active
              ? "border-primary/40 bg-primary/15 text-primary"
              : "border-separator/60 bg-content2/40 text-muted",
          )}
        >
          {label}
        </span>
      ))}
    </div>
  );
}

const AVATAR_GRADIENTS = [
  "from-sky-500/45 via-primary/35 to-indigo-500/40",
  "from-rose-500/40 via-orange-400/30 to-amber-300/35",
  "from-emerald-500/40 via-teal-400/30 to-cyan-400/35",
  "from-violet-500/40 via-fuchsia-400/30 to-pink-400/35",
  "from-amber-500/40 via-yellow-400/30 to-lime-400/30",
  "from-blue-500/40 via-cyan-400/30 to-teal-400/35",
];

function SampleDashboard() {
  const { t } = useTranslation();
  return (
    <SampleFrame titleKey="sidebar.dashboard" descKey="oobe.sample.dashboard.desc">
      <SectionPills
        items={[
          t("oobe.sample.dashboard.tab_1"),
          t("oobe.sample.dashboard.tab_2"),
          t("oobe.sample.dashboard.tab_3"),
        ]}
      />

      <div className="grid gap-3 sm:grid-cols-2 sm:gap-4 lg:grid-cols-3">
        <GlassCard className="flex items-center gap-4 p-5 sm:col-span-2">
          <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-primary/45 to-sky-400/35 text-primary-foreground">
            <AccountIcon size={28} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-lg font-semibold text-foreground">
              {t("oobe.sample.dashboard.account_name")}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted">
              <span>{t("oobe.sample.dashboard.account_server")}</span>
              <span className="h-1 w-1 rounded-full bg-muted/60" />
              <span>{t("oobe.sample.dashboard.account_level")}</span>
            </div>
            <div className="mt-3 flex items-center gap-2">
              <ClockIcon size={14} className="text-primary" />
              <span className="text-xs text-muted">
                {t("oobe.sample.dashboard.stamina_title")}
              </span>
              <span className="ml-auto text-xs font-semibold text-foreground">
                {t("oobe.sample.dashboard.stamina_value")}
              </span>
            </div>
            <div className="mt-1.5">
              <SampleMeter value={100} />
            </div>
          </div>
        </GlassCard>

        <StatCard
          icon={<CalendarIcon size={16} />}
          label={t("oobe.sample.dashboard.sign_title")}
          value={t("oobe.sample.dashboard.sign_value")}
          hint={t("oobe.sample.dashboard.sign_desc")}
        />
        <StatCard
          icon={<GachaIcon size={16} />}
          label={t("oobe.sample.dashboard.gacha_title")}
          value={t("oobe.sample.dashboard.gacha_value")}
          hint={t("oobe.sample.dashboard.gacha_desc")}
        />
        <StatCard
          icon={<BookmarkIcon size={16} />}
          label={t("oobe.sample.dashboard.todo_title")}
          value={t("oobe.sample.dashboard.todo_value")}
          hint={t("oobe.sample.dashboard.todo_desc")}
        />
      </div>
    </SampleFrame>
  );
}

const SAMPLE_CHARACTERS: Array<{
  nameKey: string;
  classKey: string;
  level: number;
  rarity: number;
  progress: number;
}> = [
  { nameKey: "name_1", classKey: "class_1", level: 80, rarity: 6, progress: 92 },
  { nameKey: "name_2", classKey: "class_2", level: 70, rarity: 5, progress: 76 },
  { nameKey: "name_3", classKey: "class_2", level: 60, rarity: 5, progress: 64 },
  { nameKey: "name_4", classKey: "class_4", level: 70, rarity: 6, progress: 81 },
  { nameKey: "name_5", classKey: "class_3", level: 50, rarity: 4, progress: 52 },
  { nameKey: "name_6", classKey: "class_1", level: 80, rarity: 6, progress: 88 },
];

function SampleCharacters() {
  const { t } = useTranslation();
  return (
    <SampleFrame titleKey="sidebar.characters" descKey="oobe.sample.characters.desc">
      <div className="flex flex-wrap items-center gap-3">
        <SectionPills
          items={[
            t("oobe.sample.characters.filter_all"),
            t("oobe.sample.characters.filter_owned"),
          ]}
        />
        <div className="ml-auto flex items-center gap-2 rounded-xl border border-separator/60 bg-content2/40 px-3 py-1.5 text-xs text-muted">
          <SearchIcon size={14} />
          {t("common.search")}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
        {SAMPLE_CHARACTERS.map((char, index) => (
          <GlassCard key={char.nameKey} className="overflow-hidden">
            <div
              className={clsx(
                "relative flex aspect-[3/4] items-center justify-center bg-gradient-to-br",
                AVATAR_GRADIENTS[index % AVATAR_GRADIENTS.length],
              )}
            >
              <span className="flex h-16 w-16 items-center justify-center rounded-full border border-white/30 bg-white/15 text-white shadow-lg backdrop-blur-sm">
                <UsersIcon size={30} />
              </span>
              <span className="absolute left-2 top-2 rounded-md bg-black/35 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                {t(`oobe.sample.characters.${char.classKey}`)}
              </span>
              <span className="absolute right-2 top-2 rounded-md bg-black/35 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                {t("oobe.sample.level", { level: char.level })}
              </span>
            </div>
            <div className="space-y-2 p-3">
              <div className="truncate text-sm font-semibold text-foreground">
                {t(`oobe.sample.characters.${char.nameKey}`)}
              </div>
              <div className="flex items-center gap-0.5 text-amber-400">
                {Array.from({ length: char.rarity }).map((_, starIndex) => (
                  <StarIcon key={starIndex} size={11} />
                ))}
              </div>
              <div className="flex items-center justify-between text-[10px] text-muted">
                <span>{t("oobe.sample.characters.progress")}</span>
                <span className="font-semibold text-foreground">{char.progress}%</span>
              </div>
              <SampleMeter value={char.progress} />
            </div>
          </GlassCard>
        ))}
      </div>
    </SampleFrame>
  );
}

const SAMPLE_MEDALS = [
  { nameKey: "name_1", earned: true },
  { nameKey: "name_2", earned: true },
  { nameKey: "name_3", earned: true },
  { nameKey: "name_4", earned: false },
  { nameKey: "name_5", earned: true },
  { nameKey: "name_6", earned: false },
];

function SampleMedals() {
  const { t } = useTranslation();
  return (
    <SampleFrame titleKey="sidebar.medals" descKey="oobe.sample.medals.desc">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SectionPills
          items={[
            t("oobe.sample.medals.group_1"),
            t("oobe.sample.medals.group_2"),
            t("oobe.sample.medals.group_3"),
          ]}
        />
        <span className="text-xs font-medium text-muted">
          {t("oobe.sample.medals.progress", { owned: 4, total: 6 })}
        </span>
      </div>

      <GlassCard className="p-4">
        <div className="mb-2 flex items-center justify-between text-xs text-muted">
          <span>{t("oobe.sample.medals.group_1")}</span>
          <span className="font-semibold text-foreground">67%</span>
        </div>
        <SampleMeter value={67} />
      </GlassCard>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {SAMPLE_MEDALS.map((medal, index) => (
          <GlassCard key={medal.nameKey} className="flex flex-col items-center gap-3 p-4 text-center">
            <span
              className={clsx(
                "flex h-16 w-16 items-center justify-center rounded-full border",
                medal.earned
                  ? "border-amber-400/40 bg-gradient-to-br from-amber-400/35 via-primary/25 to-orange-400/25 text-amber-500"
                  : "border-separator/60 bg-content2/50 text-muted/50",
              )}
            >
              <MedalIcon size={28} />
            </span>
            <div className="min-w-0 space-y-1">
              <div className="truncate text-xs font-semibold text-foreground">
                {t(`oobe.sample.medals.${medal.nameKey}`)}
              </div>
              <div className="text-[10px] text-muted">
                {t(`oobe.sample.medals.group_${(index % 3) + 1}`)}
              </div>
            </div>
          </GlassCard>
        ))}
      </div>
    </SampleFrame>
  );
}

function SampleAttendance() {
  const { t } = useTranslation();
  const roles = [
    { nameKey: "role_1", done: true },
    { nameKey: "role_2", done: true },
  ];
  return (
    <SampleFrame titleKey="sidebar.attendance" descKey="oobe.sample.attendance.desc">
      <div className="grid gap-3 sm:gap-4 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        <GlassCard className="flex flex-col gap-4 p-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="text-xs font-medium text-muted">
                {t("oobe.sample.attendance.month")}
              </div>
              <div className="mt-1 text-2xl font-bold tracking-tight text-foreground">
                {t("oobe.sample.attendance.month_value")}
              </div>
            </div>
            <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-primary/15 text-primary">
              <CalendarIcon size={22} />
            </span>
          </div>
          <SampleMeter value={60} />
          <div className="flex flex-wrap items-center gap-3">
            <GlassButton
              variant="primary"
              size="sm"
              className="pointer-events-none"
              startContent={<CheckIcon size={14} />}
            >
              {t("oobe.sample.attendance.action")}
            </GlassButton>
            <span className="text-xs text-muted">
              {t("oobe.sample.attendance.points", { value: 200 })}
            </span>
          </div>
          <div className="grid grid-cols-7 gap-1.5 pt-1">
            {Array.from({ length: 7 }).map((_, i) => {
              const day = i + 1;
              const claimed = day <= 5;
              return (
                <div
                  key={day}
                  className={clsx(
                    "flex flex-col items-center gap-1 rounded-lg border px-1 py-2 text-center",
                    claimed
                      ? "border-primary/30 bg-primary/10 text-primary"
                      : "border-separator/60 bg-content2/40 text-muted",
                  )}
                >
                  <span className="text-[10px]">{t("oobe.sample.attendance.reward", { day })}</span>
                  <span className="text-sm font-semibold">{day * 100}</span>
                  <span className="text-[9px] leading-tight">
                    {claimed
                      ? t("oobe.sample.attendance.reward_claimed")
                      : t("oobe.sample.attendance.reward_claim")}
                  </span>
                </div>
              );
            })}
          </div>
        </GlassCard>

        <div className="space-y-3">
          {roles.map((role) => (
            <GlassCard key={role.nameKey} className="flex items-center gap-3 p-4">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-primary/40 to-sky-400/30 text-primary-foreground">
                <AccountIcon size={18} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-semibold text-foreground">
                  {t(`oobe.sample.attendance.${role.nameKey}`)}
                </div>
                <div className="mt-0.5 text-xs text-muted">
                  {t("oobe.sample.attendance.points", { value: 100 })}
                </div>
              </div>
              <GlassChip color="success" size="sm">
                {t("oobe.sample.attendance.status_done")}
              </GlassChip>
            </GlassCard>
          ))}
          <GlassCard className="flex items-center gap-3 p-4 text-xs text-muted">
            <ClockIcon size={16} className="shrink-0 text-primary" />
            {t("oobe.sample.attendance.desc")}
          </GlassCard>
        </div>
      </div>
    </SampleFrame>
  );
}

const GACHA_BARS = [18, 32, 24, 48, 40, 62, 35, 70, 54, 44, 78, 58, 66, 90];
const GACHA_RECORDS = [
  { nameKey: "record_1", pulls: 6, rarity: 6 },
  { nameKey: "record_2", pulls: 27, rarity: 5 },
  { nameKey: "record_3", pulls: 34, rarity: 4 },
  { nameKey: "record_1", pulls: 61, rarity: 6 },
  { nameKey: "record_2", pulls: 68, rarity: 5 },
];

function SampleGacha() {
  const { t } = useTranslation();
  return (
    <SampleFrame titleKey="sidebar.gacha" descKey="oobe.sample.gacha.desc">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard
          icon={<GachaIcon size={16} />}
          label={t("oobe.sample.gacha.total")}
          value={t("oobe.sample.gacha.total_value")}
        />
        <StatCard
          icon={<StarIcon size={16} />}
          label={t("oobe.sample.gacha.six")}
          value={t("oobe.sample.gacha.six_value")}
        />
        <StatCard
          icon={<ClockIcon size={16} />}
          label={t("oobe.sample.gacha.avg")}
          value={t("oobe.sample.gacha.avg_value")}
        />
        <StatCard
          icon={<ChartIcon size={16} />}
          label={t("oobe.sample.gacha.rate")}
          value={t("oobe.sample.gacha.rate_value")}
        />
      </div>

      <GlassCard className="p-5">
        <div className="mb-4 flex items-center justify-between">
          <span className="text-sm font-semibold text-foreground">
            {t("oobe.sample.gacha.chart")}
          </span>
          <SectionPills
            items={[
              t("oobe.sample.gacha.pool_1"),
              t("oobe.sample.gacha.pool_2"),
              t("oobe.sample.gacha.pool_3"),
            ]}
          />
        </div>
        <div className="flex h-40 items-end gap-1.5 sm:gap-2">
          {GACHA_BARS.map((height, i) => (
            <div key={i} className="flex h-full min-w-0 flex-1 items-end">
              <div
                className="w-full rounded-t-md bg-gradient-to-t from-primary/35 to-primary/80"
                style={{ height: `${height}%` }}
              />
            </div>
          ))}
        </div>
      </GlassCard>

      <GlassCard className="divide-y divide-separator/50 p-2">
        {GACHA_RECORDS.map((record, index) => (
          <div key={index} className="flex items-center gap-3 px-3 py-3">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <StarIcon size={15} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium text-foreground">
                {t(`oobe.sample.gacha.${record.nameKey}`)}
              </div>
              <div className="mt-0.5 text-[11px] text-muted">
                {t("oobe.sample.gacha.pull", { count: record.pulls })}
              </div>
            </div>
            <span className="text-xs font-semibold text-amber-500">{record.rarity}</span>
          </div>
        ))}
      </GlassCard>
    </SampleFrame>
  );
}

const SAMPLE_TODO_ITEMS = [
  { titleKey: "item_1", done: true, dueKey: "due_today", high: true },
  { titleKey: "item_2", done: false, dueKey: "due_today", high: true },
  { titleKey: "item_3", done: true, dueKey: "due_tomorrow", high: false },
  { titleKey: "item_4", done: false, dueKey: "due_tomorrow", high: false },
  { titleKey: "item_5", done: true, dueKey: "due_tomorrow", high: false },
];

function SampleTodo() {
  const { t } = useTranslation();
  return (
    <SampleFrame
      titleKey="sidebar.todo"
      descKey="oobe.sample.todo.desc"
      actions={
        <GlassButton
          size="sm"
          variant="primary"
          className="pointer-events-none"
          startContent={<PlusIcon size={14} />}
        >
          {t("oobe.sample.todo.action")}
        </GlassButton>
      }
    >
      <div className="grid gap-3 lg:grid-cols-[220px_minmax(0,1fr)]">
        <GlassCard className="h-fit p-2">
          {[1, 2, 3].map((n) => (
            <div
              key={n}
              className={clsx(
                "flex items-center gap-2 rounded-lg px-3 py-2.5 text-sm",
                n === 1 ? "bg-primary/10 font-semibold text-primary" : "text-muted",
              )}
            >
              <BookmarkIcon size={14} />
              <span className="min-w-0 flex-1 truncate">
                {t(`oobe.sample.todo.list_${n}`)}
              </span>
              <span className="text-[10px] opacity-70">{n === 1 ? 5 : 2}</span>
            </div>
          ))}
        </GlassCard>

        <GlassCard className="divide-y divide-separator/50 p-1.5">
          {SAMPLE_TODO_ITEMS.map((item) => (
            <div key={item.titleKey} className="flex items-center gap-3 px-3 py-3.5">
              <span
                className={clsx(
                  "flex h-5 w-5 shrink-0 items-center justify-center rounded-md border",
                  item.done
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-separator bg-content2/40",
                )}
              >
                {item.done ? <CheckIcon size={12} /> : null}
              </span>
              <div className="min-w-0 flex-1">
                <div
                  className={clsx(
                    "truncate text-sm",
                    item.done ? "text-muted line-through" : "font-medium text-foreground",
                  )}
                >
                  {t(`oobe.sample.todo.${item.titleKey}`)}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-2 text-[10px] text-muted">
                  <span className="inline-flex items-center gap-1">
                    <ClockIcon size={11} />
                    {t(`oobe.sample.todo.${item.dueKey}`)}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span
                      className={clsx(
                        "h-1.5 w-1.5 rounded-full",
                        item.high ? "bg-danger" : "bg-muted/60",
                      )}
                    />
                    {item.high
                      ? t("oobe.sample.todo.priority_high")
                      : t("oobe.sample.todo.priority_normal")}
                  </span>
                </div>
              </div>
            </div>
          ))}
        </GlassCard>
      </div>
    </SampleFrame>
  );
}

const SAMPLE_DOMAINS = [
  { nameKey: "region_1", explored: 72, chest: "18 / 24", puzzle: "7 / 10" },
  { nameKey: "region_2", explored: 48, chest: "9 / 18", puzzle: "3 / 8" },
  { nameKey: "region_3", explored: 31, chest: "6 / 20", puzzle: "2 / 12" },
];

function SampleDomain() {
  const { t } = useTranslation();
  const gradients = [
    "from-emerald-500/30 via-teal-400/20 to-sky-400/20",
    "from-rose-500/30 via-orange-400/20 to-amber-300/20",
    "from-violet-500/30 via-purple-400/20 to-indigo-400/20",
  ];
  return (
    <SampleFrame titleKey="sidebar.domain" descKey="oobe.sample.domain.desc">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {SAMPLE_DOMAINS.map((region, index) => (
          <GlassCard key={region.nameKey} className="overflow-hidden">
            <div
              className={clsx(
                "flex h-24 items-center justify-between bg-gradient-to-br px-4",
                gradients[index],
              )}
            >
              <div className="flex items-center gap-2 text-foreground">
                <MapIcon size={18} />
                <span className="text-sm font-semibold">
                  {t(`oobe.sample.domain.${region.nameKey}`)}
                </span>
              </div>
              <span className="text-xl font-bold text-foreground">{region.explored}%</span>
            </div>
            <div className="space-y-3 p-4">
              <div>
                <div className="mb-1.5 flex items-center justify-between text-xs text-muted">
                  <span>{t("oobe.sample.domain.explore")}</span>
                  <span className="font-semibold text-foreground">{region.explored}%</span>
                </div>
                <SampleMeter value={region.explored} />
              </div>
              <div className="grid grid-cols-2 gap-2 text-xs">
                <div className="rounded-lg border border-separator/60 bg-content2/40 px-2.5 py-2">
                  <div className="text-[10px] text-muted">
                    {t("oobe.sample.domain.chest")}
                  </div>
                  <div className="mt-0.5 font-semibold text-foreground">{region.chest}</div>
                </div>
                <div className="rounded-lg border border-separator/60 bg-content2/40 px-2.5 py-2">
                  <div className="text-[10px] text-muted">
                    {t("oobe.sample.domain.puzzle")}
                  </div>
                  <div className="mt-0.5 font-semibold text-foreground">{region.puzzle}</div>
                </div>
              </div>
            </div>
          </GlassCard>
        ))}
      </div>
    </SampleFrame>
  );
}

const SAMPLE_FACILITIES = [
  { nameKey: "facility_1", statusKey: "status_running", progress: 100, icon: "hub" },
  { nameKey: "facility_2", statusKey: "status_producing", progress: 74, icon: "factory" },
  { nameKey: "facility_3", statusKey: "status_producing", progress: 58, icon: "leaf" },
  { nameKey: "facility_4", statusKey: "status_idle", progress: 0, icon: "users" },
];

function SampleSpaceship() {
  const { t } = useTranslation();
  return (
    <SampleFrame titleKey="sidebar.spaceship" descKey="oobe.sample.spaceship.desc">
      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard
          icon={<SatelliteIcon size={16} />}
          label={t("oobe.sample.spaceship.power")}
          value="64%"
        />
        <StatCard
          icon={<FactoryIcon size={16} />}
          label={t("oobe.sample.spaceship.queue")}
          value="2 / 3"
        />
        <StatCard
          icon={<CheckIcon size={16} />}
          label={t("oobe.sample.spaceship.facility_1")}
          value={t("oobe.sample.spaceship.status_running")}
        />
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        {SAMPLE_FACILITIES.map((facility) => (
          <GlassCard key={facility.nameKey} className="space-y-4 p-4">
            <div className="flex items-center gap-3">
              <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
                {facility.icon === "hub" ? (
                  <SatelliteIcon size={20} />
                ) : facility.icon === "factory" ? (
                  <FactoryIcon size={20} />
                ) : facility.icon === "leaf" ? (
                  <HeartIcon size={20} />
                ) : (
                  <UsersIcon size={20} />
                )}
              </span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-semibold text-foreground">
                  {t(`oobe.sample.spaceship.${facility.nameKey}`)}
                </div>
                <div className="mt-0.5 text-xs text-muted">
                  {t(`oobe.sample.spaceship.${facility.statusKey}`)}
                </div>
              </div>
              <GlassChip
                size="sm"
                color={facility.progress > 0 ? "primary" : "default"}
              >
                {facility.progress > 0
                  ? t("oobe.sample.spaceship.progress", { value: facility.progress })
                  : t("oobe.sample.spaceship.status_idle")}
              </GlassChip>
            </div>
            <SampleMeter value={facility.progress} />
            <div className="text-[11px] text-muted">
              {t("oobe.sample.spaceship.queue", { current: 2, total: 3 })}
            </div>
          </GlassCard>
        ))}
      </div>
    </SampleFrame>
  );
}

const RECRUIT_SLOTS = [
  { running: true, tags: ["tag_senior", "tag_caster", "tag_crowd"] },
  { running: true, tags: ["tag_guard", "tag_survival"] },
  { running: true, tags: ["tag_heal", "tag_caster"] },
  { running: false, tags: [] as string[] },
];

function SampleRecruitment() {
  const { t } = useTranslation();
  return (
    <SampleFrame titleKey="sidebar.recruitment" descKey="oobe.sample.recruitment.desc">
      <GlassCard className="flex flex-wrap items-center gap-3 p-4">
        <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
          <ClockIcon size={20} />
        </span>
        <div className="min-w-0">
          <div className="text-sm font-semibold text-foreground">
            {t("oobe.sample.recruitment.remaining")}
          </div>
          <div className="mt-0.5 text-xs text-muted">
            {t("oobe.sample.recruitment.refresh")}
          </div>
        </div>
        <GlassButton
          size="sm"
          variant="secondary"
          className="pointer-events-none ml-auto"
          startContent={<StarIcon size={14} />}
        >
          {t("oobe.sample.recruitment.action")}
        </GlassButton>
      </GlassCard>

      <div className="grid gap-3 sm:grid-cols-2">
        {RECRUIT_SLOTS.map((slot, index) => (
          <GlassCard key={index} className="flex flex-col gap-4 p-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
                  <BookmarkIcon size={16} />
                </span>
                {t(`oobe.sample.recruitment.slot_${index + 1}`)}
              </div>
              <GlassChip size="sm" color={slot.running ? "primary" : "default"}>
                {slot.running
                  ? t("oobe.sample.recruitment.running")
                  : t("oobe.sample.recruitment.idle")}
              </GlassChip>
            </div>
            <div className="min-h-[52px] rounded-lg border border-dashed border-separator/70 bg-content2/30 p-2">
              {slot.running ? (
                <div className="flex flex-wrap gap-1.5">
                  {slot.tags.map((tag) => (
                    <GlassChip key={tag} size="sm" variant="outline">
                      {t(`oobe.sample.recruitment.${tag}`)}
                    </GlassChip>
                  ))}
                </div>
              ) : (
                <div className="flex h-full min-h-[36px] items-center justify-center gap-1.5 text-xs text-muted">
                  <PlusIcon size={14} />
                  {t("oobe.sample.recruitment.idle")}
                </div>
              )}
            </div>
            {slot.running ? (
              <div className="flex items-center justify-between text-xs text-muted">
                <span>{t("oobe.sample.recruitment.remaining")}</span>
                <CheckIcon size={14} className="text-primary" />
              </div>
            ) : null}
          </GlassCard>
        ))}
      </div>
    </SampleFrame>
  );
}

const BASE_FACILITIES = [
  { nameKey: "facility_1", productKey: "product_1", statusKey: "status_working", output: "1,240", progress: 78 },
  { nameKey: "facility_2", productKey: "product_2", statusKey: "status_working", output: "36", progress: 64 },
  { nameKey: "facility_3", productKey: "product_3", statusKey: "status_full", output: "216", progress: 100 },
  { nameKey: "facility_4", productKey: "product_4", statusKey: "status_working", output: "18", progress: 52 },
];

function SampleBuilding() {
  const { t } = useTranslation();
  return (
    <SampleFrame titleKey="sidebar.building" descKey="oobe.sample.building.desc">
      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard
          icon={<FactoryIcon size={16} />}
          label={t("oobe.sample.building.drones")}
          value={t("oobe.sample.building.drones_value")}
        />
        <StatCard
          icon={<ChartIcon size={16} />}
          label={t("oobe.sample.building.power")}
          value={t("oobe.sample.building.power_value")}
        />
        <StatCard
          icon={<HeartIcon size={16} />}
          label={t("oobe.sample.building.fatigue")}
          value={t("oobe.sample.building.fatigue_value")}
        />
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        {BASE_FACILITIES.map((facility) => (
          <GlassCard key={facility.nameKey} className="space-y-3 p-4">
            <div className="flex items-center gap-3">
              <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <FactoryIcon size={20} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-semibold text-foreground">
                  {t(`oobe.sample.building.${facility.nameKey}`)}
                </div>
                <div className="mt-0.5 text-xs text-muted">
                  {t(`oobe.sample.building.${facility.productKey}`)}
                </div>
              </div>
              <GlassChip
                size="sm"
                color={facility.progress >= 100 ? "warning" : "primary"}
              >
                {t(`oobe.sample.building.${facility.statusKey}`)}
              </GlassChip>
            </div>
            <SampleMeter value={facility.progress} />
            <div className="flex items-center justify-between text-xs">
              <span className="text-muted">
                {t("oobe.sample.building.output", { value: facility.output })}
              </span>
              <span className="font-semibold text-foreground">{facility.progress}%</span>
            </div>
          </GlassCard>
        ))}
      </div>
    </SampleFrame>
  );
}

const GAME_DATA_ENTRIES = ["entry_1", "entry_2", "entry_3", "entry_4"];

function SampleGameData() {
  const { t } = useTranslation();
  return (
    <SampleFrame titleKey="sidebar.gamedata" descKey="oobe.sample.gamedata.desc">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard
          icon={<AccountIcon size={16} />}
          label={t("oobe.sample.gamedata.level")}
          value={t("oobe.sample.gamedata.level_value")}
        />
        <StatCard
          icon={<BookmarkIcon size={16} />}
          label={t("oobe.sample.gamedata.story")}
          value={t("oobe.sample.gamedata.story_value")}
        />
        <StatCard
          icon={<UsersIcon size={16} />}
          label={t("oobe.sample.gamedata.operators")}
          value={t("oobe.sample.gamedata.operators_value")}
        />
        <StatCard
          icon={<MedalIcon size={16} />}
          label={t("oobe.sample.gamedata.skin")}
          value={t("oobe.sample.gamedata.skin_value")}
        />
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <GlassCard className="space-y-4 p-5">
          {[
            { key: "chapter", value: 86 },
            { key: "event", value: 64 },
            { key: "collection", value: 73 },
            { key: "medal", value: 58 },
          ].map((row) => (
            <div key={row.key}>
              <div className="mb-1.5 flex items-center justify-between text-xs">
                <span className="text-muted">
                  {t(`oobe.sample.gamedata.${row.key}`)}
                </span>
                <span className="font-semibold text-foreground">
                  {t("oobe.sample.gamedata.complete", { value: row.value })}
                </span>
              </div>
              <SampleMeter value={row.value} />
            </div>
          ))}
        </GlassCard>

        <GlassCard className="divide-y divide-separator/50 p-2">
          {GAME_DATA_ENTRIES.map((key, index) => (
            <div key={key} className="flex items-center gap-3 px-3 py-3.5">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                <CheckIcon size={15} />
              </span>
              <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                {t(`oobe.sample.gamedata.${key}`)}
              </span>
              <span className="text-xs font-semibold text-muted">
                {72 + index * 7}%
              </span>
            </div>
          ))}
        </GlassCard>
      </div>
    </SampleFrame>
  );
}

function SampleAccount() {
  const { t } = useTranslation();
  return (
    <SampleFrame
      titleKey="sidebar.account"
      descKey="oobe.sample.account.desc"
      actions={
        <>
          <GlassButton
            size="sm"
            variant="secondary"
            className="pointer-events-none"
            startContent={<PlusIcon size={14} />}
          >
            {t("oobe.sample.account.action_add")}
          </GlassButton>
          <GlassButton
            size="sm"
            variant="secondary"
            className="pointer-events-none"
            startContent={<SettingsIcon size={14} />}
          >
            {t("oobe.sample.account.action_manage")}
          </GlassButton>
        </>
      }
    >
      <GlassCard className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center">
        <span className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-primary/45 via-sky-400/35 to-indigo-400/35 text-primary-foreground">
          <AccountIcon size={28} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-lg font-semibold text-foreground">
              {t("oobe.sample.account.name")}
            </span>
            <GlassChip color="success" size="sm">
              {t("oobe.sample.account.status_online")}
            </GlassChip>
          </div>
          <div className="mt-1 text-xs text-muted">
            {t("oobe.sample.account.uid", { uid: "100012345" })}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
          <span className="rounded-full border border-separator/60 bg-content2/40 px-2.5 py-1">
            {t("oobe.sample.account.skland")}
          </span>
          <span className="rounded-full border border-separator/60 bg-content2/40 px-2.5 py-1">
            {t("oobe.sample.account.server")}
          </span>
        </div>
      </GlassCard>

      <div className="grid gap-3 sm:grid-cols-2">
        {[
          {
            game: "endfield" as const,
            roleKey: "role_endfield",
            icon: "/games/endfield.png",
            level: 60,
          },
          {
            game: "arknights" as const,
            roleKey: "role_arknights",
            icon: "/games/arknights.png",
            level: 120,
          },
        ].map((role) => (
          <GlassCard key={role.game} className="flex items-center gap-3 p-4">
            <img
              src={role.icon}
              alt=""
              draggable={false}
              className="h-12 w-12 shrink-0 rounded-xl object-contain"
            />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-semibold text-foreground">
                {t(`oobe.sample.account.${role.roleKey}`)}
              </div>
              <div className="mt-0.5 text-xs text-muted">
                {t("oobe.sample.account.level_value", { level: role.level })}
              </div>
            </div>
            <GlassChip size="sm" color="primary">
              {t("oobe.sample.account.role_done")}
            </GlassChip>
          </GlassCard>
        ))}
      </div>
    </SampleFrame>
  );
}

function SampleSettings() {
  const { t } = useTranslation();
  const navIcons = [
    <SettingsIcon key="general" size={16} />,
    <SunIcon key="appearance" size={16} />,
    <GamepadIcon key="launcher" size={16} />,
    <BellIcon key="notifications" size={16} />,
    <ChartIcon key="updates" size={16} />,
    <HelpIcon key="about" size={16} />,
  ];
  const rows = [
    { labelKey: "theme", valueKey: "theme_value", toggle: true, on: true },
    { labelKey: "language", valueKey: "language_value" },
    { labelKey: "close", valueKey: "close_value" },
    { labelKey: "refresh", valueKey: "refresh_value", toggle: true, on: true },
    { labelKey: "channel", valueKey: "channel_value" },
    { labelKey: "start", valueKey: "start_value" },
  ];
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 pb-12 wide:grid wide:grid-cols-[248px_minmax(0,1fr)] wide:gap-x-6">
      <div className="space-y-4 wide:col-span-2">
        <PageHeader
          title={t("sidebar.settings")}
          description={t("oobe.sample.settings.desc")}
          actions={<SampleBadge />}
        />
        <SampleNote />
      </div>
      <GlassCard className="h-fit p-2">
        {navIcons.map((icon, index) => (
          <div
            key={index}
            className={clsx(
              "flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm",
              index === 0 ? "bg-primary/10 font-semibold text-primary" : "text-muted",
            )}
          >
            {icon}
            <span className="min-w-0 flex-1 truncate">
              {t(`oobe.sample.settings.nav_${index + 1}`)}
            </span>
          </div>
        ))}
      </GlassCard>
      <GlassCard className="divide-y divide-separator/50 p-1.5">
        {rows.map((row) => (
          <div key={row.labelKey} className="flex items-center gap-3 px-4 py-3.5">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium text-foreground">
                {t(`oobe.sample.settings.${row.labelKey}`)}
              </div>
            </div>
            <span className="text-xs text-muted">
              {t(`oobe.sample.settings.${row.valueKey}`)}
            </span>
            {row.toggle ? (
              <span
                className={clsx(
                  "relative inline-flex h-5 w-9 shrink-0 rounded-full transition-colors",
                  row.on ? "bg-primary" : "bg-content2",
                )}
              >
                <span
                  className={clsx(
                    "absolute top-0.5 h-4 w-4 rounded-full bg-white shadow",
                    row.on ? "left-[18px]" : "left-0.5",
                  )}
                />
              </span>
            ) : null}
          </div>
        ))}
      </GlassCard>
    </div>
  );
}

function SampleGame({ game }: { game: LauncherGame }) {
  const { t } = useTranslation();
  const isEndfield = game === "endfield";
  const gameIcon = isEndfield ? "/games/endfield.png" : "/games/arknights.png";
  const gameName = t(isEndfield ? "game.endfield" : "game.arknights");
  const notices = [
    { titleKey: "notice_1", dateKey: "notice_date_1" },
    { titleKey: "notice_2", dateKey: "notice_date_2" },
    { titleKey: "notice_3", dateKey: "notice_date_3" },
  ];
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex justify-end">
        <SampleBadge />
      </div>
      <div className="flex-1" />
      <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between lg:gap-4">
        <div className="lg-media-chip lg-hairline flex h-auto max-w-2xl w-full min-w-0 flex-col items-stretch overflow-hidden rounded-xl lg:h-40 lg:flex-1 lg:flex-row">
          <div className="relative m-1 flex w-full shrink-0 items-center justify-center overflow-hidden rounded-lg bg-gradient-to-br from-primary/35 via-sky-500/25 to-indigo-500/25 p-4 lg:w-64">
            <div className="flex items-center gap-3">
              <img
                src={gameIcon}
                alt=""
                draggable={false}
                className="h-14 w-14 rounded-xl object-contain shadow-lg"
              />
              <div className="min-w-0">
                <div className="text-xs font-medium text-primary/90">{gameName}</div>
                <div className="mt-1 text-base font-bold leading-snug text-foreground">
                  {t("oobe.sample.game.banner_title")}
                </div>
                <div className="mt-1 text-xs text-muted">
                  {t("oobe.sample.game.banner_desc")}
                </div>
              </div>
            </div>
          </div>
          <div className="flex min-w-0 flex-1 flex-col px-3 pb-3 pt-1 lg:py-3 lg:pl-1 lg:pr-3">
            <div className="flex items-center gap-3 border-b border-separator/50 pb-2">
              <span className="text-xs font-semibold text-foreground">
                {t("oobe.sample.game.notice_title")}
              </span>
              <div className="flex items-center gap-2 text-[11px] text-muted">
                {[1, 2, 3].map((n) => (
                  <span
                    key={n}
                    className={n === 1 ? "font-semibold text-primary" : undefined}
                  >
                    {t(`oobe.sample.game.notice_tab_${n}`)}
                  </span>
                ))}
              </div>
            </div>
            <div className="flex-1 space-y-2 pt-2">
              {notices.map((notice) => (
                <div key={notice.titleKey} className="flex items-center gap-2 text-xs">
                  <span className="min-w-0 flex-1 truncate text-foreground">
                    {t(`oobe.sample.game.${notice.titleKey}`)}
                  </span>
                  <span className="shrink-0 text-[10px] text-muted">
                    {t(`oobe.sample.game.${notice.dateKey}`)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>

        <GlassCard className="w-full shrink-0 space-y-3 p-4 lg:w-80">
          <div className="flex items-center gap-3">
            <img
              src={gameIcon}
              alt=""
              draggable={false}
              className="h-10 w-10 rounded-lg object-contain"
            />
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold text-foreground">
                {gameName}
              </div>
              <div className="mt-0.5 flex items-center gap-1.5 text-xs text-success">
                <span className="h-1.5 w-1.5 rounded-full bg-success" aria-hidden="true" />
                {t("oobe.sample.game.installed")}
              </div>
            </div>
          </div>
          <div className="space-y-1.5 rounded-lg border border-separator/60 bg-content2/40 px-3 py-2 text-[11px]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted">{t("oobe.sample.game.version")}</span>
              <span className="font-medium text-foreground">
                {t("oobe.sample.game.version_value")}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted">{t("oobe.sample.game.path")}</span>
              <span className="truncate font-medium text-foreground">
                {t("oobe.sample.game.path_value")}
              </span>
            </div>
          </div>
          <GlassButton
            variant="primary"
            fullWidth
            className="pointer-events-none"
            startContent={<GamepadIcon size={16} />}
          >
            {t("oobe.sample.game.launch")}
          </GlassButton>
        </GlassCard>
      </div>
    </div>
  );
}

const SAMPLE_POSTS = [
  { authorKey: "post_1_author", titleKey: "post_1_title", bodyKey: "post_1_body", likes: "1.2k", comments: 86, cover: true },
  { authorKey: "post_2_author", titleKey: "post_2_title", bodyKey: "post_2_body", likes: "348", comments: 24, cover: true },
  { authorKey: "post_3_author", titleKey: "post_3_title", bodyKey: "post_3_body", likes: "902", comments: 51, cover: false },
];

function SampleCommunity() {
  const { t } = useTranslation();
  return (
    <div className="flex min-h-full flex-1 gap-3 p-3 pb-28 sm:gap-4 sm:p-4 lg:p-6 wide:pb-8">
      <aside className="hidden w-56 shrink-0 flex-col gap-2 sm:flex lg:w-60 xl:w-64">
        <header className="shrink-0 px-2 pt-2">
          <img
            src="/assets/skland-logo.svg"
            alt="Skland"
            draggable={false}
            className="h-auto w-full max-w-[138px]"
          />
        </header>
        <div className="lg-material lg-glass-interactive flex h-11 items-center gap-3 rounded-2xl px-4 text-sm font-medium text-foreground">
          <SearchIcon size={18} />
          {t("common.search")}
        </div>
        <div className="lg-material flex items-center gap-2 rounded-2xl p-2">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-primary/45 to-sky-400/35 text-primary-foreground">
            <AccountIcon size={18} />
          </span>
          <span className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">
            {t("oobe.sample.account.name")}
          </span>
          <ChevronDownIcon size={14} className="shrink-0 text-muted" />
        </div>
        <div className="lg-material space-y-1 rounded-2xl p-2">
          <div className="flex items-center gap-2 rounded-lg bg-primary/10 px-2.5 py-2 text-xs font-semibold text-primary">
            <HomeIcon size={14} />
            {t("oobe.sample.community.recommend")}
          </div>
          <div className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium text-muted">
            <HeartIcon size={14} />
            {t("oobe.sample.community.follow")}
          </div>
          <div className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium text-muted">
            <UsersIcon size={14} />
            {t("oobe.sample.community.boards")}
          </div>
        </div>
        <div className="lg-material space-y-1 rounded-2xl p-2">
          {[1, 2, 3, 4].map((n) => (
            <div
              key={n}
              className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium text-muted"
            >
              <span
                className={clsx(
                  "h-2 w-2 rounded-full",
                  n === 1
                    ? "bg-primary"
                    : n === 2
                      ? "bg-sky-400"
                      : n === 3
                        ? "bg-amber-400"
                        : "bg-emerald-400",
                )}
              />
              {t(`oobe.sample.community.board_${n}`)}
            </div>
          ))}
        </div>
      </aside>

      <section className="mx-auto flex w-full max-w-3xl min-w-0 flex-1 flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            {[t("oobe.sample.community.recommend"), t("oobe.sample.community.follow")].map(
              (label, index) => (
                <span
                  key={label}
                  className={clsx(
                    "rounded-full px-3 py-1.5 text-xs font-semibold",
                    index === 0
                      ? "bg-primary/15 text-primary"
                      : "text-muted",
                  )}
                >
                  {label}
                </span>
              ),
            )}
          </div>
          <SampleBadge />
        </div>

        <div className="flex items-center gap-2 rounded-2xl border border-primary/25 bg-primary/10 px-3 py-2.5 text-xs font-medium text-foreground">
          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-danger text-danger-foreground">
            <HeartIcon size={11} />
          </span>
          <span className="min-w-0 flex-1 truncate">
            {t("oobe.sample.community.live")}
          </span>
        </div>

        <div className="lg-material flex items-center gap-2.5 rounded-2xl border border-separator/60 px-3 py-2.5">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-primary/45 to-sky-400/35 text-primary-foreground">
            <AccountIcon size={15} />
          </span>
          <GlassButton
            variant="ghost"
            size="sm"
            fullWidth
            className="pointer-events-none justify-start px-2 text-left text-xs text-muted"
          >
            {t("oobe.sample.community.composer")}
          </GlassButton>
        </div>

        {SAMPLE_POSTS.map((post) => (
          <article
            key={post.titleKey}
            className="lg-material overflow-hidden rounded-2xl border border-separator/60"
          >
            <div className="space-y-3 p-4">
              <div className="flex items-center gap-2.5">
                <span
                  className={clsx(
                    "flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br text-primary-foreground",
                    AVATAR_GRADIENTS[post.titleKey.length % AVATAR_GRADIENTS.length],
                  )}
                >
                  <AccountIcon size={16} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs font-semibold text-foreground">
                    {t(`oobe.sample.community.${post.authorKey}`)}
                  </div>
                  <div className="text-[10px] text-muted">
                    {t(`oobe.sample.community.board_${(post.titleKey.length % 4) + 1}`)}
                  </div>
                </div>
              </div>
              <div>
                <h3 className="text-sm font-semibold text-foreground">
                  {t(`oobe.sample.community.${post.titleKey}`)}
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-muted">
                  {t(`oobe.sample.community.${post.bodyKey}`)}
                </p>
              </div>
              {post.cover ? (
                <div
                  className={clsx(
                    "flex h-36 items-center justify-center rounded-xl bg-gradient-to-br sm:h-44",
                    AVATAR_GRADIENTS[(post.titleKey.length + 2) % AVATAR_GRADIENTS.length],
                  )}
                >
                  <span className="flex h-12 w-12 items-center justify-center rounded-full border border-white/30 bg-white/15 text-white">
                    <StarIcon size={22} />
                  </span>
                </div>
              ) : null}
              <div className="flex items-center gap-4 text-[11px] text-muted">
                <span className="inline-flex items-center gap-1.5">
                  <HeartIcon size={13} />
                  {t("oobe.sample.community.likes", { count: post.likes })}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <BookmarkIcon size={13} />
                  {t("oobe.sample.community.comments", { count: post.comments })}
                </span>
              </div>
            </div>
          </article>
        ))}
      </section>
    </div>
  );
}
