import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { GlassButton, GlassCard, GlassSpinner } from "@/components/ui/glass";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import {
  DownloadIcon,
  GlobeIcon,
  RefreshIcon,
} from "@/components/ui/app-icon";
import { PluginIcon, SearchIcon } from "@/components/icons";
import { installPluginFromUrl } from "@/utils/pluginService";
import { refreshExternalPlugins } from "@/plugins/runtime";
import { resolveLocalized } from "@/plugins/types";
import logger from "@/utils/logger";
import { addMessage } from "@/utils/messageStore";

/** 插件市场在线平台 API 根地址（公开只读端点，无需鉴权）。 */
const MARKETPLACE_ORIGIN = "https://marketplace.msk-network.cn";
const MARKETPLACE_API = `${MARKETPLACE_ORIGIN}/api`;

/** `GET /api/packages` 返回的市场插件条目（客户端只消费这些字段）。 */
export interface MarketplacePackage {
  id: string;
  name: { zh: string; en: string };
  description: { zh: string; en: string };
  iconUrl: string | null;
  homepage: string | null;
  category: string;
  downloads: number;
  owner: { username: string; displayName: string | null } | null;
  latest: {
    version: string;
    size: number;
    sha256: string;
    changelog: string;
    publishedAt: string;
    downloadUrl: string;
  } | null;
}

function absoluteUrl(marketplaceUrl: string, origin: string): string {
  if (/^https?:\/\//i.test(marketplaceUrl)) return marketplaceUrl;
  return `${origin}${marketplaceUrl}`;
}

interface PluginMarketplaceProps {
  /** 当前已安装插件 id（用于标记「已安装」状态）。 */
  installedIds: string[];
  /** 安装成功后刷新宿主插件列表。 */
  onChanged: () => Promise<void>;
}

/**
 * 插件市场区块：从 marketplace.msk-network.cn 拉取公开插件列表，
 * 支持搜索与一键安装（zip 下载 → SHA-256 校验 → 热安装，无需重启）。
 */
export function PluginMarketplace({ installedIds, onChanged }: PluginMarketplaceProps) {
  const { t, i18n } = useTranslation();
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<MarketplacePackage[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [installingId, setInstallingId] = useState<string | null>(null);
  const requestRef = useRef(0);

  const load = useCallback(async (search: string) => {
    const requestId = ++requestRef.current;
    try {
      const response = await fetch(
        `${MARKETPLACE_API}/packages?q=${encodeURIComponent(search)}&sort=updated`,
      );
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const data = (await response.json()) as { packages?: MarketplacePackage[] };
      if (requestId !== requestRef.current) return;
      setItems(data.packages ?? []);
      setError(null);
    } catch (err) {
      if (requestId !== requestRef.current) return;
      logger.warn(`Marketplace fetch failed: ${String(err)}`, "PluginMarketplace");
      setError(t("plugins.market.load_failed"));
    } finally {
      if (requestId === requestRef.current) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    setLoading(true);
    const timer = window.setTimeout(() => void load(query), query ? 250 : 0);
    return () => window.clearTimeout(timer);
  }, [query, load]);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await load(query);
    } finally {
      setRefreshing(false);
    }
  };

  const installedSet = useMemo(() => new Set(installedIds), [installedIds]);

  const handleInstall = async (pkg: MarketplacePackage) => {
    if (installingId || !pkg.latest) return;
    // 与本地安装一致：先弹第三方风险确认。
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
      const zipUrl = absoluteUrl(pkg.latest.downloadUrl, MARKETPLACE_ORIGIN);
      await installPluginFromUrl(pkg.id, zipUrl, pkg.latest.sha256);
      addMessage({
        type: "info",
        title: t("plugins.market.installed_message", {
          name: resolveLocalized(pkg.name, i18n.language) || pkg.id,
        }),
        tag: "plugins",
      });
      await refreshExternalPlugins();
      await onChanged();
    } catch (err) {
      logger.warn(`Marketplace install failed: ${String(err)}`, "PluginMarketplace");
      addMessage({
        type: "warn",
        title: t("plugins.market.install_failed"),
        body: err instanceof Error ? err.message : String(err),
        tag: "plugins",
      });
    } finally {
      setInstallingId(null);
    }
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter((pkg) => {
      const name = resolveLocalized(pkg.name, i18n.language) || "";
      const desc = resolveLocalized(pkg.description, i18n.language) || "";
      return (
        pkg.id.toLowerCase().includes(q) ||
        name.toLowerCase().includes(q) ||
        desc.toLowerCase().includes(q)
      );
    });
  }, [items, query, i18n.language]);

  return (
    <GlassCard className="glass-surface border border-separator/60 p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <GlobeIcon className="h-4 w-4 text-primary-text shrink-0" />
          <h2 className="text-sm font-semibold text-foreground">
            {t("plugins.market.title")}
          </h2>
          <a
            href={MARKETPLACE_ORIGIN}
            target="_blank"
            rel="noreferrer"
            className="text-xs text-muted hover:text-primary-text"
            title={MARKETPLACE_ORIGIN}
          >
            marketplace.msk-network.cn
          </a>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative">
            <SearchIcon className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted pointer-events-none text-sm" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("plugins.market.search_placeholder")}
              className="lg-field h-8 w-48 pl-8 pr-3 rounded-lg text-sm text-foreground placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
          </div>
          <GlassButton
            size="sm"
            variant="secondary"
            onPress={() => void handleRefresh()}
            isLoading={refreshing}
            startContent={<RefreshIcon className="h-4 w-4" />}
          >
            {t("plugins.refresh")}
          </GlassButton>
        </div>
      </div>

      {error ? (
        <div className="flex items-center gap-2 text-sm text-danger-text py-2">
          {error}
          <GlassButton
            size="sm"
            variant="secondary"
            onPress={() => void handleRefresh()}
          >
            {t("plugins.refresh")}
          </GlassButton>
        </div>
      ) : loading ? (
        <div className="flex items-center justify-center gap-2 py-6 text-sm text-muted">
          <GlassSpinner className="h-4 w-4" />
          {t("plugins.market.loading")}
        </div>
      ) : filtered.length === 0 ? (
        <div className="py-6 text-center text-sm text-muted">
          {t("plugins.market.empty")}
        </div>
      ) : (
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((pkg) => {
            const name = resolveLocalized(pkg.name, i18n.language) || pkg.id;
            const description = resolveLocalized(pkg.description, i18n.language);
            const installed = installedSet.has(pkg.id);
            const busy = installingId === pkg.id;
            return (
              <div
                key={pkg.id}
                className="rounded-xl border border-separator/60 bg-foreground/[0.03] p-3 space-y-2"
              >
                <div className="flex items-start gap-2">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-foreground/5 text-primary-text">
                    {pkg.iconUrl ? (
                      <img
                        src={pkg.iconUrl}
                        alt=""
                        className="h-full w-full rounded-lg object-cover"
                      />
                    ) : (
                      <PluginIcon className="h-4 w-4" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium text-foreground">
                      {name}
                    </div>
                    <div className="truncate text-[11px] text-muted">
                      v{pkg.latest?.version ?? "—"} · {pkg.owner?.displayName || pkg.owner?.username || pkg.id}
                    </div>
                  </div>
                  {installed && (
                    <span className="shrink-0 rounded-full bg-success/15 px-2 py-0.5 text-[10px] text-success-text">
                      {t("plugins.market.installed_badge")}
                    </span>
                  )}
                </div>
                {description && (
                  <p className="line-clamp-2 text-xs text-muted min-h-8">{description}</p>
                )}
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-muted">
                    {t("plugins.market.downloads", { count: pkg.downloads })}
                  </span>
                  {pkg.latest && !installed && (
                    <GlassButton
                      size="sm"
                      variant="secondary"
                      onPress={() => void handleInstall(pkg)}
                      isLoading={busy}
                      startContent={<DownloadIcon className="h-3.5 w-3.5" />}
                    >
                      {t("plugins.market.install")}
                    </GlassButton>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </GlassCard>
  );
}
