import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  GlassButton,
  GlassCard,
  GlassInput,
  GlassSelect,
  GlassSwitch,
} from "@/components/ui/glass";
import { SettingsDivider, SettingsRow } from "@/components/ui/settings-row";
import {
  buildSettingsSections,
  SettingsMobileNav,
  SettingsSideNav,
} from "@/components/settings-nav";
import { ChevronDownIcon } from "@/components/ui/app-icon";
import { guideSnapshot } from "@/data/guideSnapshot";
import { GuideMarker } from "./shared";

const APP_VERSION = "0.1.0";
const APP_CODENAME = "wafarin";
const TAURI_VERSION = "2.9.5";

const SECTION_ICON_PATHS: Record<string, ReactNode> = {
  general: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 01-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-4 0v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83-2.83l.06-.06A1.65 1.65 0 004.68 15a1.65 1.65 0 00-1.51-1H3a2 2 0 010-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 012.83-2.83l.06.06A1.65 1.65 0 009 4.68a1.65 1.65 0 001-1.51V3a2 2 0 014 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 2.83l-.06.06A1.65 1.65 0 0019.4 9a1.65 1.65 0 001.51 1H21a2 2 0 010 4h-.09a1.65 1.65 0 00-1.51 1z" />
    </>
  ),
  network: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18" />
      <path d="M12 3a15 15 0 014 9 15 15 0 01-4 9 15 15 0 01-4-9 15 15 0 014-9z" />
    </>
  ),
  "game-launch": (
    <>
      <path d="M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664z" />
      <path d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
    </>
  ),
  appearance: <path d="M12 2.69l5.66 5.66a8 8 0 11-11.31 0z" />,
  "system-resource": (
    <>
      <path d="M3 3v18h18" />
      <path d="M7 14l3-3 3 3 4-5" />
    </>
  ),
  todo: (
    <>
      <path d="M9 11l3 3L22 4" />
      <path d="M21 12v7a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2h11" />
    </>
  ),
  developer: (
    <>
      <polyline points="16 18 22 12 16 6" />
      <polyline points="8 6 2 12 8 18" />
    </>
  ),
  about: (
    <>
      <circle cx="12" cy="12" r="10" />
      <path d="M12 16v-4M12 8h.01" />
    </>
  ),
};

function SettingsCard({
  id,
  iconKey,
  title,
  description,
  children,
}: {
  id: string;
  iconKey: string;
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <GlassCard
      id={id}
      className="shrink-0 p-4 sm:p-6 lg-material border border-separator/90"
    >
      <h2 className="text-lg font-semibold mb-6 flex items-center gap-3">
        <div className="w-8 h-8 rounded-xl bg-primary/10 flex items-center justify-center ring-1 ring-primary/20 shrink-0">
          <svg
            className="w-4 h-4 text-primary-text"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
            strokeWidth="1.5"
          >
            {SECTION_ICON_PATHS[iconKey]}
          </svg>
        </div>
        <div className="min-w-0">
          <p className="font-semibold">{title}</p>
          {description ? (
            <p className="text-sm font-normal text-muted mt-0.5">{description}</p>
          ) : null}
        </div>
      </h2>
      {children}
    </GlassCard>
  );
}

function SwitchRow({
  id,
  title,
  description,
  selected,
}: {
  id: string;
  title: string;
  description?: string;
  selected: boolean;
}) {
  return (
    <div id={id} className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <p className="font-medium text-foreground">{title}</p>
        {description ? (
          <p className="text-sm text-muted mt-0.5">{description}</p>
        ) : null}
      </div>
      <GlassSwitch isSelected={selected} className="pointer-events-none shrink-0">
        <GlassSwitch.Control>
          <GlassSwitch.Thumb />
        </GlassSwitch.Control>
      </GlassSwitch>
    </div>
  );
}

function SelectRow({
  id,
  title,
  description,
  value,
  options,
  placeholder,
}: {
  id: string;
  title: string;
  description?: string;
  value?: string;
  options: Array<{ value: string; label: string }>;
  placeholder?: string;
}) {
  return (
    <SettingsRow
      id={id}
      title={title}
      description={description}
      control={
        <GlassSelect
          value={value ?? null}
          placeholder={placeholder}
          options={options}
          onChange={() => {}}
          className="pointer-events-none min-w-40"
        />
      }
    />
  );
}

/**
 * 设置页的静态模板：复刻真实 `pages/settings.tsx` 的双栏布局、左侧分区导航
 * 与 8 张设置卡片，所有开关/下拉都取自离线快照里的偏好设置且不可交互。
 */
export default function GuideSettings() {
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const prefs = guideSnapshot.preferences;
  const sections = buildSettingsSections({
    supportsLauncher: true,
    supportsTray: true,
    supportsUpdateChecks: true,
  });
  const noop = () => {};

  const sklandOptions = [
    { value: "", label: t("settings.general.feed_pinned_account_none") },
    ...guideSnapshot.sklandAccounts.map((a) => ({
      value: a.userId,
      label: a.nickname || a.userId,
    })),
  ];
  const roleOptions = guideSnapshot.accounts.map((a) => ({
    value: a.id,
    label: a.nickname,
  }));
  const languageLabel = zh ? "简体中文" : "English";
  const closeActionOptions = [
    { value: "close", label: t("settings.general.close_action_close") },
    {
      value: "minimize_to_tray",
      label: t("settings.general.close_action_minimize"),
    },
    { value: "ask", label: t("settings.general.close_action_ask") },
  ];

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col pb-12 wide:grid wide:h-full wide:max-w-5xl wide:grid-cols-[248px_minmax(0,1fr)] wide:grid-rows-[auto_minmax(0,1fr)] wide:gap-x-6 wide:pb-0">
      <header className="shrink-0 wide:col-start-1 wide:row-start-1">
        <h1 className="text-2xl font-bold tracking-tight text-foreground lg:text-3xl">
          {t("settings.title")}
        </h1>
        <p className="mt-1.5 text-foreground/70">{t("common.managePreferences")}</p>
      </header>

      <SettingsMobileNav
        sections={sections}
        activeAnchor="settings-general"
        query=""
        onQueryChange={noop}
        onJumpItem={noop}
        onJumpSection={noop}
      />

      <div className="wide:col-start-1 wide:row-start-2 wide:flex wide:min-h-0 wide:flex-col">
        <SettingsSideNav
          sections={sections}
          activeAnchor="settings-general"
          query=""
          onQueryChange={noop}
          onJumpItem={noop}
          onJumpSection={noop}
        />
      </div>

      <div
        data-no-ovs
        className="mt-6 min-w-0 space-y-6 wide:col-start-2 wide:row-span-2 wide:row-start-1 wide:-ml-2 wide:-mr-2 wide:-mt-4 wide:min-h-0 wide:overflow-y-auto wide:overflow-x-hidden wide:pb-6 wide:pl-2 wide:pr-2 wide:pt-4 wide:scroll-touch"
      >
        <SettingsCard
          id="settings-general"
          iconKey="general"
          title={t("settings.general.title")}
        >
          <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 sm:gap-4">
              <div id="settings-language" className="min-w-0">
                <p className="font-medium text-foreground">
                  {t("settings.general.language")}
                </p>
                <p className="text-sm text-muted mt-0.5">
                  {zh ? "选择您偏好的界面语言" : "Choose your preferred language"}
                </p>
              </div>
              <div className="w-full sm:w-48">
                <GlassButton
                  variant="outline"
                  tabIndex={-1}
                  className="w-full justify-between gap-2 pointer-events-none"
                  endContent={<ChevronDownIcon size={14} className="shrink-0" />}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <svg
                      className="w-4 h-4 text-muted shrink-0"
                      fill="none"
                      stroke="currentColor"
                      viewBox="0 0 24 24"
                      strokeWidth="1.5"
                    >
                      <circle cx="12" cy="12" r="10" />
                      <path d="M2 12h20" />
                      <path d="M12 2a15.3 15.3 0 014 10 15.3 15.3 0 01-4 10 15.3 15.3 0 01-4-10 15.3 15.3 0 014-10z" />
                    </svg>
                    <span className="truncate">{languageLabel}</span>
                  </span>
                </GlassButton>
              </div>
            </div>

            <SettingsDivider />

            <SwitchRow
              id="settings-refresh-on-switch"
              title={t("settings.general.refresh_on_switch")}
              description={t("settings.general.refresh_on_switch_desc")}
              selected={prefs.refreshOnSwitch}
            />

            <SettingsDivider />

            <SwitchRow
              id="settings-lazy-load"
              title={t("settings.general.lazy_load")}
              description={t("settings.general.lazy_load_desc")}
              selected={prefs.lazyLoadEnabled}
            />

            <SettingsDivider />

            <SwitchRow
              id="settings-wiki-detail-preload"
              title={t("settings.general.wiki_detail_preload")}
              description={t("settings.general.wiki_detail_preload_desc")}
              selected={prefs.wikiDetailPreload}
            />

            <SettingsDivider />

            <div id="settings-feed-pinned-account">
              <SelectRow
                id="settings-feed-pinned-account-select"
                title={t("settings.general.feed_pinned_account")}
                description={t("settings.general.feed_pinned_account_desc")}
                value=""
                placeholder={t("settings.general.feed_pinned_account_none")}
                options={sklandOptions}
              />
            </div>

            <SettingsDivider />

            <div id="settings-close-action">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 sm:gap-4">
                <div className="min-w-0">
                  <p className="font-medium text-foreground">
                    {t("settings.general.close_action")}
                  </p>
                  <p className="text-sm text-muted mt-0.5">
                    {t("settings.general.close_action_desc")}
                  </p>
                </div>
                <div className="flex gap-2 max-w-full overflow-x-auto scroll-touch [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                  {closeActionOptions.map((opt) => (
                    <span
                      key={opt.value}
                      className={`px-3 py-2 rounded-lg text-sm border transition-all shrink-0 ${
                        prefs.closeAction === opt.value
                          ? "border-primary/50 bg-primary/10 text-primary-text font-medium"
                          : "border-separator/40 text-muted"
                      }`}
                    >
                      {opt.label}
                    </span>
                  ))}
                </div>
              </div>
            </div>

            <SettingsDivider />

            <div id="settings-tray-user">
              <SelectRow
                id="settings-tray-user-select"
                title={t("settings.general.tray_user")}
                description={t("settings.general.tray_user_desc")}
                value={guideSnapshot.selectedAccountId}
                placeholder={zh ? "未选择" : "None"}
                options={roleOptions}
              />
            </div>
          </div>
        </SettingsCard>

        <SettingsCard
          id="settings-network"
          iconKey="network"
          title={t("settings.network.title")}
          description={t("settings.network.desc")}
        >
          <div className="space-y-6">
            <div id="settings-proxy-enable">
              <SwitchRow
                id="settings-proxy-enable-switch"
                title={t("settings.general.proxy_enable")}
                description={t("settings.general.proxy_enable_desc")}
                selected={false}
              />
            </div>

            <SettingsDivider />

            <div
              id="settings-proxy-protocol"
              className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0">
                <p className="font-medium text-foreground">
                  {t("settings.general.proxy_protocol")}
                  <span className="ml-1.5 align-middle text-[11px] font-normal text-muted">
                    ({t("settings.general.proxy_protocol_required")})
                  </span>
                </p>
                <p className="mt-0.5 text-sm text-muted">
                  {t("settings.general.proxy_protocol_desc")}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1 rounded-xl border border-separator/50 p-1">
                {[
                  { value: "http", label: t("settings.general.proxy_type_http") },
                  { value: "socks5", label: t("settings.general.proxy_type_socks5") },
                ].map((opt, idx) => (
                  <span
                    key={opt.value}
                    className={`px-3 py-1.5 rounded-lg text-sm ${
                      idx === 0
                        ? "bg-primary/10 text-primary-text font-medium"
                        : "text-muted"
                    }`}
                  >
                    {opt.label}
                  </span>
                ))}
              </div>
            </div>

            <SettingsDivider />

            <div
              id="settings-proxy-host"
              className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_160px] sm:items-end"
            >
              <div className="min-w-0 space-y-1.5">
                <p className="text-xs font-medium text-muted">
                  {t("settings.general.proxy_host")}
                </p>
                <GlassInput
                  readOnly
                  tabIndex={-1}
                  placeholder={t("settings.general.proxy_host_placeholder")}
                  className="pointer-events-none"
                />
              </div>
              <div className="min-w-0 space-y-1.5">
                <p className="text-xs font-medium text-muted">
                  {t("settings.general.proxy_port")}
                </p>
                <GlassInput
                  readOnly
                  tabIndex={-1}
                  placeholder="7890"
                  className="pointer-events-none"
                />
              </div>
            </div>

            <SettingsDivider />

            <div id="settings-proxy-exclude" className="min-w-0 space-y-1.5">
              <p className="font-medium text-foreground">
                {t("settings.general.proxy_exclude")}
              </p>
              <GlassInput
                readOnly
                tabIndex={-1}
                placeholder={t("settings.general.proxy_exclude_placeholder")}
                className="pointer-events-none"
              />
            </div>

            <SettingsDivider />

            <div id="settings-proxy-auth" className="space-y-3">
              <div className="min-w-0">
                <p className="font-medium text-foreground">
                  {t("settings.general.proxy_auth")}
                  <span className="ml-1.5 align-middle text-[11px] font-normal text-muted">
                    ({t("settings.general.proxy_username_optional")})
                  </span>
                </p>
                <p className="mt-0.5 text-sm text-muted">
                  {t("settings.general.proxy_auth_http_desc")}
                </p>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <GlassInput
                  readOnly
                  tabIndex={-1}
                  placeholder={t("settings.general.proxy_username_optional")}
                  className="pointer-events-none"
                />
                <GlassInput
                  readOnly
                  tabIndex={-1}
                  type="password"
                  placeholder={t("settings.general.proxy_password_optional")}
                  className="pointer-events-none"
                />
              </div>
            </div>

            <SettingsDivider />

            <div id="settings-proxy-remote-dns">
              <SwitchRow
                id="settings-proxy-remote-dns-switch"
                title={t("settings.general.proxy_remote_dns")}
                description={t("settings.general.proxy_remote_dns_desc")}
                selected={false}
              />
            </div>

            <SettingsDivider />

            <div id="settings-proxy-import-system">
              <SettingsRow
                title={t("settings.general.proxy_import_system")}
                description={t("settings.general.proxy_import_system_desc")}
                control={
                  <GlassButton
                    variant="outline"
                    size="sm"
                    tabIndex={-1}
                    className="pointer-events-none"
                  >
                    {t("settings.general.proxy_import_system")}
                  </GlassButton>
                }
              />
            </div>
          </div>
        </SettingsCard>

        <SettingsCard
          id="settings-game-launch"
          iconKey="game-launch"
          title={t("settings.game_launch.title")}
        >
          <div className="space-y-6">
            <SelectRow
              id="settings-cancel-behavior"
              title={t("launcher.cancel_download_behavior")}
              description={t("launcher.cancel_download_behavior_desc")}
              value="ask"
              options={[
                { value: "ask", label: t("launcher.cancel_behavior_ask") },
                { value: "keep", label: t("launcher.cancel_behavior_keep") },
                { value: "delete", label: t("launcher.cancel_behavior_delete") },
              ]}
            />
            <SettingsDivider />
            <SwitchRow
              id="settings-dx11"
              title={t("settings.game_launch.dx11")}
              description={t("settings.game_launch.dx11_desc")}
              selected={false}
            />
            <SettingsDivider />
            <SelectRow
              id="settings-download-threads"
              title={t("settings.game_launch.download_threads")}
              description={t("settings.game_launch.download_threads_desc")}
              value="8"
              options={["4", "8", "16"].map((v) => ({ value: v, label: v }))}
            />
            <SettingsDivider />
            <SelectRow
              id="settings-deploy-threads"
              title={t("settings.game_launch.deploy_threads")}
              description={t("settings.game_launch.deploy_threads_desc")}
              value="4"
              options={["2", "4", "8"].map((v) => ({ value: v, label: v }))}
            />
            <SettingsDivider />
            <SwitchRow
              id="settings-download-resume"
              title={t("settings.game_launch.download_resume")}
              description={t("settings.game_launch.download_resume_desc")}
              selected
            />
            <SettingsDivider />
            <SelectRow
              id="settings-verify-threads"
              title={t("settings.game_launch.verify_threads")}
              description={t("settings.game_launch.verify_threads_desc")}
              value="4"
              options={["2", "4", "8"].map((v) => ({ value: v, label: v }))}
            />
            <SettingsDivider />
            <SelectRow
              id="settings-bg-media"
              title={t("settings.game_launch.bg_media")}
              description={t("settings.game_launch.bg_media_desc")}
              value="video"
              options={[
                { value: "video", label: t("settings.game_launch.bg_media_video") },
                { value: "image", label: t("settings.game_launch.bg_media_image") },
              ]}
            />
            <SettingsDivider />
            <SwitchRow
              id="settings-silent-launch"
              title={t("settings.game_launch.silent_launch_title")}
              description={t("settings.game_launch.silent_launch_desc")}
              selected={false}
            />
          </div>
        </SettingsCard>

        <SettingsCard
          id="settings-appearance"
          iconKey="appearance"
          title={t("settings.appearance.title")}
        >
          <div className="space-y-6">
            <SelectRow
              id="settings-theme-mode"
              title={t("settings.appearance.theme_mode")}
              description={t("settings.appearance.theme_mode_desc")}
              value={prefs.themeMode}
              options={[
                { value: "light", label: t("settings.general.theme_light") },
                { value: "dark", label: t("settings.general.theme_dark") },
                { value: "system", label: t("settings.general.theme_system") },
              ]}
            />
            <SettingsDivider />
            <div id="settings-theme-color">
              <SettingsRow
                title={t("settings.appearance.theme_color")}
                description={t("settings.appearance.theme_color_desc")}
                control={
                  <div className="flex items-center gap-2">
                    <span
                      className="h-8 w-8 rounded-lg border border-separator/70"
                      style={{ backgroundColor: prefs.themeColorLabel }}
                    />
                    <span className="font-mono text-xs text-muted">
                      {prefs.themeColorLabel}
                    </span>
                  </div>
                }
              />
            </div>
            <SettingsDivider />
            <div id="settings-background-image">
              <SettingsRow
                title={t("settings.appearance.bg_image")}
                description={t("settings.appearance.bg_image_desc")}
                control={
                  <div className="flex items-center gap-3">
                    <span className="text-xs text-muted">
                      {t("settings.appearance.bg_blur")} {prefs.glassClarity}%
                    </span>
                    <GlassButton
                      variant="outline"
                      size="sm"
                      tabIndex={-1}
                      className="pointer-events-none"
                    >
                      {t("settings.appearance.bg_image_select")}
                    </GlassButton>
                  </div>
                }
              />
            </div>
          </div>
        </SettingsCard>

        <SettingsCard
          id="settings-system-resource"
          iconKey="system-resource"
          title={t("settings.system_resource.title")}
        >
          <div className="space-y-6">
            <SelectRow
              id="settings-sys-refresh"
              title={t("settings.system_resource.refresh")}
              description={t("settings.system_resource.refresh_desc")}
              value="2"
              options={["1", "2", "5"].map((v) => ({ value: v, label: `${v}s` }))}
            />
            <SettingsDivider />
            <SelectRow
              id="settings-sys-unit"
              title={t("settings.system_resource.unit")}
              description={t("settings.system_resource.unit_desc")}
              value="auto"
              options={[
                { value: "auto", label: t("card:system_resource_unit_auto") },
                { value: "binary", label: t("card:system_resource_unit_binary") },
                { value: "decimal", label: t("card:system_resource_unit_decimal") },
                { value: "bit", label: t("card:system_resource_unit_bit") },
              ]}
            />
            <SettingsDivider />
            <SelectRow
              id="settings-sys-rotate"
              title={t("settings.system_resource.rotate")}
              description={t("settings.system_resource.rotate_desc")}
              value="0"
              options={[{ value: "0", label: t("card:system_resource_rotate_off") }]}
            />
            <SettingsDivider />
            <SelectRow
              id="settings-sys-precision"
              title={t("settings.system_resource.precision")}
              description={t("settings.system_resource.precision_desc")}
              value="1"
              options={["0", "1", "2"].map((v) => ({ value: v, label: v }))}
            />
            <SettingsDivider />
            <SwitchRow
              id="settings-sys-thresholds"
              title={t("settings.system_resource.thresholds")}
              description={t("settings.system_resource.thresholds_desc")}
              selected
            />
            <SettingsDivider />
            <SwitchRow
              id="settings-sys-sparklines"
              title={t("settings.system_resource.sparklines")}
              description={t("settings.system_resource.sparklines_desc")}
              selected
            />
            <SettingsDivider />
            <SwitchRow
              id="settings-sys-accent"
              title={t("settings.system_resource.accent")}
              description={t("settings.system_resource.accent_desc")}
              selected={false}
            />
            <SettingsDivider />
            <SelectRow
              id="settings-sys-template"
              title={t("settings.system_resource.template")}
              description={t("settings.system_resource.template_desc")}
              value="default"
              options={[{ value: "default", label: "Default" }]}
            />
          </div>
        </SettingsCard>

        <SettingsCard
          id="settings-todo"
          iconKey="todo"
          title={t("settings.todo.title")}
        >
          <div className="space-y-6">
            <SelectRow
              id="settings-todo-sort"
              title={t("settings.todo.sort_mode")}
              description={t("settings.todo.sort_mode_desc")}
              value="manual"
              options={[
                { value: "manual", label: t("card:todo_sort_manual") },
                { value: "priority", label: t("card:todo_sort_priority") },
                { value: "due", label: t("card:todo_sort_due") },
                { value: "created", label: t("card:todo_sort_created") },
              ]}
            />
            <SettingsDivider />
            <SwitchRow
              id="settings-todo-hide-completed"
              title={t("settings.todo.hide_completed")}
              description={t("settings.todo.hide_completed_desc")}
              selected={false}
            />
            <SettingsDivider />
            <SwitchRow
              id="settings-todo-priority"
              title={t("settings.todo.priority")}
              description={t("settings.todo.priority_desc")}
              selected
            />
            <SettingsDivider />
            <SwitchRow
              id="settings-todo-due"
              title={t("settings.todo.due")}
              description={t("settings.todo.due_desc")}
              selected
            />
            <SettingsDivider />
            <SwitchRow
              id="settings-todo-color"
              title={t("settings.todo.color")}
              description={t("settings.todo.color_desc")}
              selected
            />
            <SettingsDivider />
            <SwitchRow
              id="settings-todo-icon"
              title={t("settings.todo.icon")}
              description={t("settings.todo.icon_desc")}
              selected
            />
          </div>
        </SettingsCard>

        <SettingsCard
          id="settings-developer"
          iconKey="developer"
          title={t("settings.developer.title")}
        >
          <div className="space-y-6">
            <SwitchRow
              id="settings-developer-enable"
              title={t("settings.developer.enable")}
              description={t("settings.developer.enable_desc")}
              selected={false}
            />
          </div>
        </SettingsCard>

        <SettingsCard
          id="settings-about"
          iconKey="about"
          title={t("settings.update.about_section")}
        >
          <div className="space-y-5">
            <div className="flex items-center gap-4">
              <img
                src="/app-icon.png"
                alt="EndProtocol"
                className="w-16 h-16 rounded-2xl ring-1 ring-separator/50"
              />
              <div className="flex-1 min-w-0">
                <h3 className="text-xl font-bold text-foreground">EndProtocol</h3>
                <p className="text-sm text-muted mt-0.5">
                  {zh ? "跨平台森空岛桌面客户端" : "Cross-platform Skland desktop client"}
                </p>
                <div className="flex items-center gap-2 mt-1.5 flex-wrap">
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-success/15 text-success-text border border-success/20">
                    {zh ? "已是最新" : "Up to Date"}
                  </span>
                  <span className="text-[11px] text-muted">
                    v{APP_VERSION} · {APP_CODENAME}
                  </span>
                </div>
              </div>
            </div>

            <SettingsDivider />

            <div id="settings-update-channel">
              <p className="text-sm font-medium text-foreground mb-2">
                {t("settings.update_channel.title")}
              </p>
              <p className="text-xs text-muted mb-3">
                {t("settings.update_channel.desc")}
              </p>
              <div className="flex gap-2">
                {[
                  {
                    value: "stable",
                    label: t("settings.update_channel.stable"),
                    desc: t("settings.update_channel.stable_desc"),
                  },
                  {
                    value: "preview",
                    label: t("settings.update_channel.preview"),
                    desc: t("settings.update_channel.preview_desc"),
                  },
                ].map((opt) => {
                  const active = prefs.updateChannel === opt.value;
                  return (
                    <span
                      key={opt.value}
                      className={`lg-material flex-1 p-3 rounded-xl border transition-all text-left ${
                        active ? "border-primary/50 bg-primary/5" : "border-separator/40"
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        <span
                          className={`w-3 h-3 rounded-full border-2 flex items-center justify-center shrink-0 ${
                            active ? "border-primary" : "border-muted/40"
                          }`}
                        >
                          {active ? (
                            <span className="w-1.5 h-1.5 rounded-full bg-primary" />
                          ) : null}
                        </span>
                        <span className="min-w-0">
                          <span className="block text-xs font-medium text-foreground">
                            {opt.label}
                          </span>
                          <span className="block text-[10px] text-muted mt-0.5">
                            {opt.desc}
                          </span>
                        </span>
                      </span>
                    </span>
                  );
                })}
              </div>
            </div>

            <SettingsDivider />

            <div id="settings-update-source">
              <p className="text-sm font-medium text-foreground mb-2">
                {t("settings.update_source.title")}
              </p>
              <p className="text-xs text-muted mb-3">
                {t("settings.update_source.desc")}
              </p>
              <div className="flex gap-2">
                {[
                  {
                    value: "github",
                    label: t("settings.update_source.github"),
                    desc: t("settings.update_source.github_desc"),
                  },
                  {
                    value: "mirror",
                    label: t("settings.update_source.mirror"),
                    desc: t("settings.update_source.mirror_desc"),
                  },
                ].map((opt) => {
                  const active = opt.value === "github";
                  return (
                    <span
                      key={opt.value}
                      className={`lg-material flex-1 p-3 rounded-xl border transition-all text-left ${
                        active ? "border-primary/50 bg-primary/5" : "border-separator/40"
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        <span
                          className={`w-3 h-3 rounded-full border-2 flex items-center justify-center shrink-0 ${
                            active ? "border-primary" : "border-muted/40"
                          }`}
                        >
                          {active ? (
                            <span className="w-1.5 h-1.5 rounded-full bg-primary" />
                          ) : null}
                        </span>
                        <span className="min-w-0">
                          <span className="block text-xs font-medium text-foreground">
                            {opt.label}
                          </span>
                          <span className="block text-[10px] text-muted mt-0.5">
                            {opt.desc}
                          </span>
                        </span>
                      </span>
                    </span>
                  );
                })}
              </div>
            </div>

            <SettingsDivider />

            <div id="settings-update-versions" className="grid grid-cols-2 gap-3">
              {[
                { label: t("settings.update.app_version"), value: APP_VERSION },
                { label: t("settings.update.tauri_version"), value: TAURI_VERSION },
                { label: t("settings.update.platform"), value: "Windows 11 x64" },
                {
                  label: t("settings.update.latest_version"),
                  value: `v${APP_VERSION}`,
                },
              ].map((item) => (
                <div
                  key={item.label}
                  className="p-3 rounded-xl lg-material border border-separator/40"
                >
                  <p className="text-[11px] text-muted uppercase tracking-wider mb-1">
                    {item.label}
                  </p>
                  <p className="text-sm font-semibold text-foreground">{item.value}</p>
                </div>
              ))}
            </div>

            <div className="text-[11px] text-muted">
              {t("settings.update.release_date")}: 2026/12/20
            </div>

            <GlassButton
              variant="outline"
              fullWidth
              tabIndex={-1}
              className="pointer-events-none"
            >
              {zh ? "检查更新" : "Check for Updates"}
            </GlassButton>

            <SettingsDivider />

            <div id="settings-license">
              <h4 className="text-sm font-semibold text-foreground mb-2">
                {t("settings.update.license")}
              </h4>
              <p className="text-xs text-muted">
                GNU Affero General Public License v3.0 (AGPL-3.0)
              </p>
              <p className="text-[11px] text-muted/60 mt-1">
                {t("settings.update.license_desc")}
              </p>
            </div>

            <SettingsDivider />

            <div id="settings-credits">
              <h4 className="text-sm font-semibold text-foreground mb-3">
                {t("settings.update.open_source_credits")}
              </h4>
              <div className="space-y-1.5">
                {[
                  { name: "Tauri", desc: "Desktop framework" },
                  { name: "React", desc: "UI library" },
                  { name: "React Router", desc: "Client-side routing" },
                ].map((item) => (
                  <div
                    key={item.name}
                    className="flex items-center justify-between rounded-lg border border-separator/40 px-3 py-2 text-xs"
                  >
                    <span className="font-medium text-foreground">{item.name}</span>
                    <span className="text-muted">{item.desc}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </SettingsCard>
      </div>

      <GuideMarker />
    </div>
  );
}
