import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";

import {
  GlassButton,
  GlassCard,
  GlassChip,
  GlassSkeleton,
  GlassSpinner,
} from "@/components/ui/glass";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { PluginReadme } from "@/components/plugin-readme";
import {
  DownloadIcon,
  GlobeIcon,
  RefreshIcon,
  StoreIcon,
} from "@/components/ui/app-icon";
import {
  CheckIcon,
  ChevronLeftIcon,
  ClockIcon,
  ExternalLinkIcon,
  PluginIcon,
  SearchIcon,
} from "@/components/icons";
import { cn } from "@/lib/utils";
import {
  MARKETPLACE_ORIGIN,
  absoluteMarketplaceUrl,
  fetchMarketplacePackages,
  type MarketplacePackage,
} from "@/utils/marketplaceService";
import { installPluginFromUrl } from "@/utils/pluginService";
import { refreshExternalPlugins, usePluginInfos } from "@/plugins/runtime";
import { resolveLocalized } from "@/plugins/types";
import { openInAppBrowser } from "@/stores/inAppBrowser";
import logger from "@/utils/logger";
import { addMessage } from "@/utils/messageStore";

const KNOWN_CATEGORIES = ["plugin", "game", "tool", "theme", "service"] as const;
const SKELETON_COUNT = 6;
const MARKETPLACE_HOST = MARKETPLACE_ORIGIN.replace(/^https?:\/\//, "");

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(2)} MB`;
}

function formatDate(iso: string | undefined, language: string): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString(language.startsWith("zh") ? "zh-CN" : "en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

/**
 * 插件市场全屏页（`/marketplace`）。
 *
 * 由 `FullscreenLayout` 承载（不在 `DashboardLayout` 的侧栏/内容区里），
 * 形态参考 Qoder 插件市场：整窗左栏为固定分类导航（当前集合、各分类计数、
 * 返回应用与网页版入口），右侧顶栏为搜索 + 刷新，主区为带 16:9 封面的插件卡片
 * 网格；点击卡片在右侧主区进入详情（封面上方画廊、元信息、README、版本历史、
 * 安装说明与一键安装）。窄屏（`narrow:`，Android）隐藏左栏，改由顶栏返回 +
 * 横向分类条导航。
 * 数据来自 marketplace.msk-network.cn 的公开只读 API。
 */
export default function MarketplacePage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();

  const [items, setItems] = useState<MarketplacePackage[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  /** 当前集合：`all` | `installed` | `category:<category>` */
  const [collection, setCollection] = useState("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeMedia, setActiveMedia] = useState<string | null>(null);
  const [installingId, setInstallingId] = useState<string | null>(null);

  const infos = usePluginInfos();
  const installedIds = useMemo(
    () =>
      infos
        .filter((info) => !info.id.startsWith("__invalid__:"))
        .map((info) => info.id),
    [infos],
  );
  const installedSet = useMemo(() => new Set(installedIds), [installedIds]);

  const load = useCallback(async (manual = false) => {
    if (manual) setRefreshing(true);
    try {
      const result = await fetchMarketplacePackages({ sort: "updated" });
      if (result.ok) {
        setItems(result.packages);
        setError(null);
      } else {
        setError(result.error);
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const localizedText = useCallback(
    (value: { zh?: string; en?: string } | null | undefined): string => {
      if (!value) return "";
      return resolveLocalized(value, i18n.language) || value.zh || value.en || "";
    },
    [i18n.language],
  );

  const categoryLabel = useCallback(
    (category: string): string => {
      const key = (category || "plugin").toLowerCase();
      return (KNOWN_CATEGORIES as readonly string[]).includes(key)
        ? t(`marketplace.categories.${key}`)
        : category;
    },
    [t],
  );

  const categories = useMemo(() => {
    const counts = new Map<string, number>();
    for (const pkg of items) {
      const key = pkg.category || "plugin";
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return Array.from(counts.entries()).sort(
      (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
    );
  }, [items]);

  const collections = useMemo(() => {
    const installedCount = items.filter((pkg) => installedSet.has(pkg.id)).length;
    return [
      { key: "all", label: t("marketplace.categories.all"), count: items.length },
      {
        key: "installed",
        label: t("marketplace.categories.installed"),
        count: installedCount,
      },
      ...categories.map(([category, count]) => ({
        key: `category:${category}`,
        label: categoryLabel(category),
        count,
      })),
    ];
  }, [items, installedSet, categories, categoryLabel, t]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = items;
    if (collection === "installed") {
      list = list.filter((pkg) => installedSet.has(pkg.id));
    } else if (collection.startsWith("category:")) {
      const category = collection.slice("category:".length);
      list = list.filter((pkg) => (pkg.category || "plugin") === category);
    }
    if (q) {
      list = list.filter((pkg) => {
        const name = localizedText(pkg.name);
        const description = localizedText(pkg.description);
        const author = pkg.owner?.displayName || pkg.owner?.username || "";
        return (
          pkg.id.toLowerCase().includes(q) ||
          name.toLowerCase().includes(q) ||
          description.toLowerCase().includes(q) ||
          author.toLowerCase().includes(q)
        );
      });
    }
    return list;
  }, [items, collection, query, installedSet, localizedText]);

  const selectedPkg = useMemo(
    () => (selectedId ? items.find((pkg) => pkg.id === selectedId) ?? null : null),
    [items, selectedId],
  );

  /** 第三方风险确认 → 下载 zip（SHA-256 校验）→ 热安装 → 刷新宿主插件列表。 */
  const handleInstall = useCallback(
    async (pkg: MarketplacePackage) => {
      if (installingId || !pkg.latest) return;
      const confirmed = await confirmDialog({
        title: t("plugins.third_party_warning_title"),
        body: (
          <div className="space-y-2 text-sm text-muted">
            <p>{t("plugins.third_party_warning_body_1")}</p>
            <p>{t("plugins.third_party_warning_body_2")}</p>
          </div>
        ),
        confirmText: t("plugins.third_party_warning_confirm"),
        cancelText: t("plugins.cancel"),
        tone: "danger",
      });
      if (!confirmed) return;

      setInstallingId(pkg.id);
      try {
        const zipUrl = absoluteMarketplaceUrl(pkg.latest.downloadUrl);
        if (!zipUrl) throw new Error("Missing download URL");
        await installPluginFromUrl(pkg.id, zipUrl, pkg.latest.sha256);
        addMessage({
          type: "info",
          title: t("marketplace.installed_message", {
            name: localizedText(pkg.name) || pkg.id,
          }),
          tag: "plugins",
        });
        await refreshExternalPlugins();
      } catch (err) {
        logger.warn(
          `Marketplace install failed: ${String(err)}`,
          "MarketplacePage",
        );
        addMessage({
          type: "warn",
          title: t("marketplace.install_failed"),
          body: err instanceof Error ? err.message : String(err),
          tag: "plugins",
        });
      } finally {
        setInstallingId(null);
      }
    },
    [installingId, localizedText, t],
  );

  const openDetail = (packageId: string) => {
    setSelectedId(packageId);
    setActiveMedia(null);
  };

  const selectCollection = (key: string) => {
    setCollection(key);
    setSelectedId(null);
  };

  const resetFilters = () => {
    setQuery("");
    setCollection("all");
  };

  /** 退出全屏市场页：有历史就退一格，直接落地（如启动恢复）时回仪表板。 */
  const goBackToApp = () => {
    const idx = (window.history.state as { idx?: number } | null)?.idx;
    if (typeof idx === "number" && idx > 0) navigate(-1);
    else navigate("/");
  };

  // ---------------------------------------------------------------------
  // 详情内容（渲染在右侧主区内，左栏保持可见）
  // ---------------------------------------------------------------------
  const renderDetail = (pkg: MarketplacePackage) => {
    const name = localizedText(pkg.name) || pkg.id;
    const description = localizedText(pkg.description);
    const owner =
      pkg.owner?.displayName ||
      pkg.owner?.username ||
      t("marketplace.unknown_author");
    const installed = installedSet.has(pkg.id);
    const busy = installingId === pkg.id;
    const media = [
      ...(pkg.coverUrl
        ? [
            {
              id: "cover",
              url: absoluteMarketplaceUrl(pkg.coverUrl) ?? pkg.coverUrl,
              label: t("marketplace.media_cover"),
            },
          ]
        : []),
      ...(pkg.images ?? []).map((image, index) => ({
        id: image.id,
        url: absoluteMarketplaceUrl(image.url) ?? image.url,
        label: t("marketplace.media_image", { index: index + 1 }),
      })),
    ];
    const preview =
      media.find((item) => item.id === activeMedia) ?? media[0] ?? null;
    const versions = pkg.versions ?? [];
    const homepage = absoluteMarketplaceUrl(pkg.homepage);
    const webUrl = `${MARKETPLACE_ORIGIN}/package/${encodeURIComponent(pkg.id)}`;

    return (
      <div className="space-y-5">
        <div className="flex items-center justify-end">
          <button
            type="button"
            onClick={() => openInAppBrowser(webUrl)}
            className="inline-flex items-center gap-1.5 text-xs text-muted transition-colors hover:text-primary-text"
          >
            {t("marketplace.view_on_web")}
            <ExternalLinkIcon className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* 头部卡：封面/配图画廊 + 插件信息 */}
        <GlassCard className="glass-surface overflow-hidden border border-separator/60">
          <div className="grid gap-0 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
            <div className="border-b border-separator/50 bg-foreground/[0.02] lg:border-b-0 lg:border-r">
              <div className="relative aspect-[16/10] w-full overflow-hidden bg-foreground/[0.04]">
                {preview ? (
                  <img
                    src={preview.url}
                    alt={preview.label}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-xs text-muted">
                    <PluginIcon className="h-8 w-8" />
                    {t("marketplace.no_cover")}
                  </div>
                )}
              </div>
              {media.length > 1 ? (
                <div className="flex gap-2 overflow-x-auto p-3">
                  {media.map((item) => {
                    const active = preview?.id === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        aria-label={item.label}
                        aria-pressed={active}
                        onClick={() => setActiveMedia(item.id)}
                        className={cn(
                          "shrink-0 overflow-hidden rounded-xl border transition-all",
                          active
                            ? "border-primary ring-2 ring-primary/30"
                            : "border-separator/60 opacity-70 hover:opacity-100",
                        )}
                      >
                        <img
                          src={item.url}
                          alt={item.label}
                          loading="lazy"
                          className="h-14 w-24 object-cover"
                        />
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </div>

            <div className="flex flex-col gap-4 p-5 sm:p-6">
              <div className="flex items-start gap-3">
                <div className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-2xl bg-foreground/5 text-primary-text">
                  {pkg.iconUrl ? (
                    <img
                      src={pkg.iconUrl}
                      alt=""
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <PluginIcon className="h-6 w-6" />
                  )}
                </div>
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h1 className="break-words text-xl font-semibold text-foreground">
                      {name}
                    </h1>
                    {installed ? (
                      <GlassChip size="sm" variant="soft" color="success">
                        {t("marketplace.installed")}
                      </GlassChip>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted">
                    <span>{t("marketplace.by_author", { author: owner })}</span>
                    <span>·</span>
                    <span className="font-mono">{pkg.id}</span>
                  </div>
                </div>
              </div>

              {description ? (
                <p className="text-sm leading-relaxed text-muted">
                  {description}
                </p>
              ) : null}

              <div className="flex flex-wrap gap-2">
                <GlassChip size="sm" variant="soft" color="primary">
                  {categoryLabel(pkg.category)}
                </GlassChip>
                {pkg.latest ? (
                  <GlassChip size="sm" variant="soft" color="default">
                    v{pkg.latest.version}
                  </GlassChip>
                ) : null}
              </div>

              <dl className="grid grid-cols-3 gap-2 rounded-xl border border-separator/50 bg-foreground/[0.02] p-3 text-center">
                <div className="min-w-0">
                  <dt className="text-[10px] text-muted">
                    {t("marketplace.info_downloads")}
                  </dt>
                  <dd className="mt-0.5 truncate text-sm font-semibold text-foreground tabular-nums">
                    {pkg.downloads.toLocaleString()}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-[10px] text-muted">
                    {t("marketplace.latest_version")}
                  </dt>
                  <dd className="mt-0.5 truncate font-mono text-sm font-semibold text-foreground">
                    {pkg.latest ? `v${pkg.latest.version}` : "—"}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-[10px] text-muted">
                    {t("marketplace.info_updated")}
                  </dt>
                  <dd className="mt-0.5 truncate text-xs font-medium text-foreground">
                    {formatDate(pkg.updatedAt, i18n.language)}
                  </dd>
                </div>
              </dl>

              <div className="mt-auto flex flex-wrap items-center gap-2">
                {pkg.latest && !installed ? (
                  <GlassButton
                    variant="primary"
                    size="md"
                    onPress={() => void handleInstall(pkg)}
                    isLoading={busy}
                    startContent={<DownloadIcon className="h-4 w-4" />}
                  >
                    {t("marketplace.install")}
                  </GlassButton>
                ) : installed ? (
                  <GlassChip size="lg" variant="soft" color="success">
                    {t("marketplace.installed")}
                  </GlassChip>
                ) : (
                  <span className="text-xs text-muted">
                    {t("marketplace.install_ready_description")}
                  </span>
                )}
                {homepage ? (
                  <GlassButton
                    size="md"
                    variant="secondary"
                    onPress={() => openInAppBrowser(homepage)}
                    startContent={<GlobeIcon className="h-4 w-4" />}
                  >
                    {t("marketplace.homepage")}
                  </GlassButton>
                ) : null}
              </div>
            </div>
          </div>
        </GlassCard>

        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="min-w-0 space-y-5">
            <GlassCard className="glass-surface space-y-3 border border-separator/60 p-4 sm:p-5">
              <h2 className="text-sm font-semibold text-foreground">
                {t("marketplace.about_title")}
              </h2>
              {pkg.readme ? (
                <div className="rounded-xl border border-separator/50 bg-foreground/[0.02] p-4">
                  <PluginReadme markdown={pkg.readme} />
                </div>
              ) : (
                <div className="text-xs text-muted">
                  {t("marketplace.readme_empty")}
                </div>
              )}
            </GlassCard>
          </div>

          <aside className="min-w-0 space-y-5 lg:sticky lg:top-1 lg:self-start">
            <GlassCard className="glass-surface space-y-3 border border-separator/60 p-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-foreground">
                  {t("marketplace.versions_title")}
                </h2>
                <span className="text-[11px] tabular-nums text-muted">
                  {versions.length}
                </span>
              </div>
              {versions.length === 0 ? (
                <div className="py-4 text-center text-xs text-muted">
                  {t("marketplace.versions_empty")}
                </div>
              ) : (
                <div className="space-y-2">
                  {versions.map((version) => (
                    <div
                      key={version.version}
                      className="rounded-xl border border-separator/50 bg-foreground/[0.02] p-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-xs font-semibold text-foreground">
                          v{version.version}
                        </span>
                        <span className="text-[11px] text-muted">
                          {formatDate(version.publishedAt, i18n.language)}
                        </span>
                      </div>
                      {version.changelog ? (
                        <p className="mt-1 line-clamp-3 whitespace-pre-wrap text-xs leading-5 text-muted">
                          {version.changelog}
                        </p>
                      ) : null}
                      <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-muted">
                        <DownloadIcon className="h-3 w-3" />
                        {version.downloads}
                        <span>·</span>
                        {formatBytes(version.size)}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </GlassCard>

            <GlassCard className="glass-surface space-y-3 border border-separator/60 p-4">
              <h2 className="text-sm font-semibold text-foreground">
                {t("marketplace.info_title")}
              </h2>
              <dl className="space-y-2 text-xs">
                {[
                  [t("marketplace.info_id"), pkg.id, true],
                  [t("marketplace.info_author"), owner, false],
                  [t("marketplace.info_category"), categoryLabel(pkg.category), false],
                  [
                    t("marketplace.info_downloads"),
                    pkg.downloads.toLocaleString(),
                    false,
                  ],
                  [
                    t("marketplace.info_updated"),
                    formatDate(pkg.updatedAt, i18n.language),
                    false,
                  ],
                ].map(([label, value, mono]) => (
                  <div
                    key={String(label)}
                    className="flex items-start justify-between gap-3"
                  >
                    <dt className="shrink-0 text-muted">{label}</dt>
                    <dd
                      className={cn(
                        "min-w-0 break-all text-right font-medium text-foreground",
                        mono && "font-mono",
                      )}
                    >
                      {value}
                    </dd>
                  </div>
                ))}
              </dl>
            </GlassCard>

            <GlassCard className="glass-surface space-y-2.5 border border-separator/60 p-4">
              <h2 className="text-sm font-semibold text-foreground">
                {t("marketplace.install_steps_title")}
              </h2>
              <ol className="space-y-2 text-xs leading-5 text-muted">
                {[
                  t("marketplace.install_steps_1"),
                  t("marketplace.install_steps_2"),
                  t("marketplace.install_steps_3"),
                ].map((step, index) => (
                  <li key={step} className="flex gap-2">
                    <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-foreground/5 text-[10px] font-semibold text-foreground/80">
                      {index + 1}
                    </span>
                    <span>{step}</span>
                  </li>
                ))}
              </ol>
            </GlassCard>
          </aside>
        </div>
      </div>
    );
  };

  // ---------------------------------------------------------------------
  // 页面外壳：整窗左栏（分类导航）+ 右侧主区（顶栏 + 内容）
  // ---------------------------------------------------------------------
  const activeLabel =
    collections.find((item) => item.key === collection)?.label ??
    t("marketplace.categories.all");
  const canReset = Boolean(query.trim()) || collection !== "all";

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      {/*
       * 左侧固定导航栏（桌面 wide；窄屏隐藏，改由顶栏返回 + 横向分类条）。
       *
       * 不铺自己的底色：毛玻璃来自 `FullscreenLayout` 的 `.frost-main.frost-with-sidebar`
       * 磨砂层（与 `DashboardLayout` 的应用侧栏同源）。这里的 `w-64`（16rem）必须与
       * `App.tsx` 传给 `FullscreenLayout` 的 `frostSidebarWidth` 保持一致，否则磨砂带
       * 宽度和侧栏对不上。
       */}
      <aside className="hidden w-64 shrink-0 flex-col border-r border-separator/50 wide:flex">
        <div className="flex h-14 shrink-0 items-center gap-2.5 border-b border-separator/40 px-4">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary-text">
            <StoreIcon className="h-4 w-4" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-semibold text-foreground">
              {t("marketplace.title")}
            </div>
            <div className="truncate font-mono text-[10px] text-muted">
              {MARKETPLACE_HOST}
            </div>
          </div>
          <button
            type="button"
            onClick={goBackToApp}
            aria-label={t("marketplace.back_to_app")}
            title={t("marketplace.back_to_app")}
            className="lg-control flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-muted transition-colors hover:text-foreground"
          >
            <ChevronLeftIcon className="h-4 w-4" />
          </button>
        </div>

        <nav className="min-h-0 flex-1 space-y-1 overflow-y-auto scroll-touch px-3 py-3">
          <div className="px-3 pb-1 text-[11px] font-medium uppercase tracking-wider text-muted">
            {t("marketplace.categories_label")}
          </div>
          {collections.map((item) => {
            const active = !selectedPkg && collection === item.key;
            const Icon =
              item.key === "all"
                ? StoreIcon
                : item.key === "installed"
                  ? CheckIcon
                  : PluginIcon;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => selectCollection(item.key)}
                aria-current={active ? "true" : undefined}
                className={cn(
                  "flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm transition-colors",
                  active
                    ? "bg-foreground/[0.07] font-medium text-foreground"
                    : "text-muted hover:bg-foreground/[0.04] hover:text-foreground",
                )}
              >
                <Icon className="h-4 w-4 shrink-0 opacity-80" />
                <span className="min-w-0 flex-1 truncate">{item.label}</span>
                <span className="shrink-0 text-[11px] tabular-nums text-muted">
                  {item.count}
                </span>
              </button>
            );
          })}
        </nav>

        <div className="shrink-0 space-y-2 border-t border-separator/40 p-3">
          <GlassButton
            size="sm"
            variant="secondary"
            fullWidth
            onPress={() => openInAppBrowser(MARKETPLACE_ORIGIN)}
            startContent={<GlobeIcon className="h-4 w-4" />}
          >
            {t("marketplace.open_website")}
          </GlassButton>
        </div>
      </aside>

      {/* 右侧主区 */}
      <section className="flex min-h-0 min-w-0 flex-1 flex-col">
        {/* 顶栏：搜索 / 刷新 / 返回 */}
        <header className="flex h-14 shrink-0 items-center gap-2 border-b border-separator/50 px-3 sm:px-5">
          {selectedPkg ? (
            <>
              <GlassButton
                size="sm"
                variant="tertiary"
                onPress={() => setSelectedId(null)}
                startContent={<ChevronLeftIcon className="h-4 w-4" />}
              >
                {t("marketplace.back")}
              </GlassButton>
              <div className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                {localizedText(selectedPkg.name) || selectedPkg.id}
              </div>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={goBackToApp}
                aria-label={t("marketplace.back_to_app")}
                title={t("marketplace.back_to_app")}
                className="lg-control flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-foreground wide:hidden"
              >
                <ChevronLeftIcon className="h-4 w-4" />
              </button>
              <div className="relative min-w-0 flex-1 sm:max-w-md">
                <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-sm text-muted" />
                <input
                  type="text"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={t("marketplace.search_placeholder")}
                  className="lg-field h-9 w-full rounded-xl pl-8 pr-3 text-sm text-foreground placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-primary/40"
                />
              </div>
              <div className="ml-auto flex shrink-0 items-center gap-2">
                <GlassButton
                  size="sm"
                  variant="secondary"
                  onPress={() => void load(true)}
                  isLoading={refreshing}
                  aria-label={t("marketplace.refresh")}
                  startContent={<RefreshIcon className="h-4 w-4" />}
                >
                  <span className="hidden sm:inline">
                    {t("marketplace.refresh")}
                  </span>
                </GlassButton>
                <GlassButton
                  size="sm"
                  variant="secondary"
                  isIconOnly
                  className="wide:hidden"
                  onPress={() => openInAppBrowser(MARKETPLACE_ORIGIN)}
                  aria-label={t("marketplace.open_website")}
                  title={t("marketplace.open_website")}
                  startContent={<GlobeIcon className="h-4 w-4" />}
                />
              </div>
            </>
          )}
        </header>

        {/* 窄屏横向分类条 */}
        {selectedPkg ? null : (
          <div className="flex shrink-0 gap-2 overflow-x-auto border-b border-separator/40 px-4 py-2.5 scroll-touch wide:hidden">
            {collections.map((item) => {
              const active = collection === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => selectCollection(item.key)}
                  className={cn(
                    "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs transition-colors",
                    active
                      ? "border-primary/50 bg-primary/10 font-medium text-primary-text"
                      : "border-separator/60 bg-foreground/[0.03] text-muted hover:text-foreground",
                  )}
                >
                  {item.label}
                  <span className="tabular-nums opacity-70">{item.count}</span>
                </button>
              );
            })}
          </div>
        )}

        {/* 内容滚动区 */}
        <div className="min-h-0 flex-1 overflow-y-auto scroll-touch px-4 py-5 sm:px-6">
          <div
            className={cn(
              "mx-auto w-full",
              selectedPkg ? "max-w-[1280px]" : "max-w-[1500px]",
            )}
          >
            {selectedPkg ? (
              renderDetail(selectedPkg)
            ) : (
              <div className="space-y-4">
                {error ? (
                  <GlassCard className="glass-surface border border-separator/60 p-8 text-center">
                    <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-foreground/5 text-muted">
                      <StoreIcon className="h-6 w-6" />
                    </div>
                    <div className="mt-3 text-sm font-medium text-foreground">
                      {t("marketplace.load_failed")}
                    </div>
                    <div className="mt-1 text-xs text-muted">{error}</div>
                    <div className="mt-4">
                      <GlassButton
                        size="sm"
                        variant="secondary"
                        onPress={() => {
                          setLoading(true);
                          void load(true);
                        }}
                        startContent={<RefreshIcon className="h-4 w-4" />}
                      >
                        {t("marketplace.retry")}
                      </GlassButton>
                    </div>
                  </GlassCard>
                ) : loading ? (
                  <>
                    <div className="flex items-center gap-2 text-xs text-muted">
                      <GlassSpinner className="h-3.5 w-3.5" />
                      {t("marketplace.loading")}
                    </div>
                    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
                      {Array.from({ length: SKELETON_COUNT }, (_, index) => (
                        <GlassCard
                          key={index}
                          className="glass-surface overflow-hidden border border-separator/60"
                        >
                          <GlassSkeleton className="aspect-[16/9] w-full rounded-none" />
                          <div className="space-y-2.5 p-4">
                            <div className="flex items-center gap-3">
                              <GlassSkeleton className="h-9 w-9 rounded-xl" />
                              <div className="flex-1 space-y-1.5">
                                <GlassSkeleton className="h-3.5 w-2/3" />
                                <GlassSkeleton className="h-2.5 w-1/2" />
                              </div>
                            </div>
                            <GlassSkeleton className="h-3 w-full" />
                            <GlassSkeleton className="h-3 w-4/5" />
                          </div>
                        </GlassCard>
                      ))}
                    </div>
                  </>
                ) : items.length === 0 ? (
                  <GlassCard className="glass-surface border border-separator/60 p-10 text-center">
                    <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-foreground/5 text-muted">
                      <StoreIcon className="h-6 w-6" />
                    </div>
                    <div className="mt-3 text-sm font-medium text-foreground">
                      {t("marketplace.empty_title")}
                    </div>
                    <div className="mx-auto mt-1 max-w-sm text-xs text-muted">
                      {t("marketplace.empty_description")}
                    </div>
                  </GlassCard>
                ) : filtered.length === 0 ? (
                  <GlassCard className="glass-surface border border-separator/60 p-10 text-center">
                    <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-foreground/5 text-muted">
                      <SearchIcon className="h-5 w-5" />
                    </div>
                    <div className="mt-3 text-sm font-medium text-foreground">
                      {t("marketplace.filtered_empty_title")}
                    </div>
                    <div className="mt-1 text-xs text-muted">
                      {t("marketplace.filtered_empty_description")}
                    </div>
                    <div className="mt-4">
                      <GlassButton
                        size="sm"
                        variant="secondary"
                        onPress={resetFilters}
                      >
                        {t("marketplace.clear_filter")}
                      </GlassButton>
                    </div>
                  </GlassCard>
                ) : (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
                      <span>
                        {t("marketplace.count", { count: filtered.length })}
                        <span className="mx-1.5 opacity-50">·</span>
                        {activeLabel}
                      </span>
                      {canReset ? (
                        <button
                          type="button"
                          onClick={resetFilters}
                          className="transition-colors hover:text-primary-text"
                        >
                          {t("marketplace.clear_filter")}
                        </button>
                      ) : null}
                    </div>

                    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
                      {filtered.map((pkg) => {
                        const name = localizedText(pkg.name) || pkg.id;
                        const description = localizedText(pkg.description);
                        const owner =
                          pkg.owner?.displayName ||
                          pkg.owner?.username ||
                          t("marketplace.unknown_author");
                        const installed = installedSet.has(pkg.id);
                        const busy = installingId === pkg.id;
                        const cover = absoluteMarketplaceUrl(pkg.coverUrl);
                        return (
                          <GlassCard
                            key={pkg.id}
                            role="button"
                            tabIndex={0}
                            onClick={() => openDetail(pkg.id)}
                            onKeyDown={(event) => {
                              if (event.key === "Enter" || event.key === " ") {
                                event.preventDefault();
                                openDetail(pkg.id);
                              }
                            }}
                            className="glass-surface group flex cursor-pointer flex-col overflow-hidden border border-separator/60 transition-colors hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
                          >
                            <div className="relative aspect-[16/9] w-full overflow-hidden border-b border-separator/50 bg-foreground/[0.04]">
                              {cover ? (
                                <img
                                  src={cover}
                                  alt={`${name} ${t("marketplace.media_cover")}`}
                                  loading="lazy"
                                  decoding="async"
                                  className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.03]"
                                />
                              ) : (
                                <div className="flex h-full w-full items-center justify-center text-xs text-muted">
                                  {t("marketplace.no_cover")}
                                </div>
                              )}
                              <div className="absolute left-3 top-3">
                                <GlassChip size="sm" variant="soft" color="default">
                                  {categoryLabel(pkg.category)}
                                </GlassChip>
                              </div>
                              {installed ? (
                                <div className="absolute right-3 top-3">
                                  <GlassChip size="sm" variant="solid" color="success">
                                    {t("marketplace.installed")}
                                  </GlassChip>
                                </div>
                              ) : null}
                            </div>

                            <div className="flex flex-1 flex-col gap-2.5 p-4">
                              <div className="flex items-start gap-2.5">
                                <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-foreground/5 text-primary-text">
                                  {pkg.iconUrl ? (
                                    <img
                                      src={pkg.iconUrl}
                                      alt=""
                                      className="h-full w-full object-cover"
                                    />
                                  ) : (
                                    <PluginIcon className="h-4 w-4" />
                                  )}
                                </div>
                                <div className="min-w-0 flex-1">
                                  <h3 className="truncate text-sm font-semibold text-foreground">
                                    {name}
                                  </h3>
                                  <p className="mt-0.5 truncate text-[11px] text-muted">
                                    {t("marketplace.by_author", { author: owner })}
                                    {pkg.latest ? ` · v${pkg.latest.version}` : ""}
                                  </p>
                                </div>
                              </div>

                              <p className="line-clamp-2 min-h-[2.5rem] text-xs leading-5 text-muted">
                                {description || t("marketplace.no_description")}
                              </p>

                              <div className="mt-auto flex items-center justify-between gap-2 border-t border-separator/50 pt-3">
                                <span className="inline-flex items-center gap-1 text-[11px] text-muted">
                                  <DownloadIcon className="h-3.5 w-3.5" />
                                  <span className="tabular-nums">
                                    {pkg.downloads.toLocaleString()}
                                  </span>
                                </span>
                                {installed ? (
                                  <GlassChip size="sm" variant="soft" color="success">
                                    <CheckIcon className="h-3 w-3" />
                                    {t("marketplace.installed")}
                                  </GlassChip>
                                ) : pkg.latest ? (
                                  <div
                                    onClick={(event) => event.stopPropagation()}
                                    onKeyDown={(event) => event.stopPropagation()}
                                  >
                                    <GlassButton
                                      size="sm"
                                      variant="secondary"
                                      onPress={() => void handleInstall(pkg)}
                                      isLoading={busy}
                                      startContent={
                                        <DownloadIcon className="h-3.5 w-3.5" />
                                      }
                                    >
                                      {t("marketplace.install")}
                                    </GlassButton>
                                  </div>
                                ) : (
                                  <span className="inline-flex items-center gap-1 text-[11px] text-muted">
                                    <ClockIcon className="h-3.5 w-3.5" />
                                    {t("marketplace.versions_empty")}
                                  </span>
                                )}
                              </div>
                            </div>
                          </GlassCard>
                        );
                      })}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
