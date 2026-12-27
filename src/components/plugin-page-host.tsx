import { useNavigate } from "react-router-dom";

import { GlassButton, GlassCard } from "@/components/ui/glass";
import { PluginErrorBoundary } from "@/components/plugin-error-boundary";
import { getPluginPageByNavKey, usePluginPages } from "@/plugins/registry";
import { hostApi } from "@/plugins/hostApi";

/**
 * 插件页面宿主：按 navKey 从插件注册表取出页面组件并渲染。
 * 页面的外层布局（侧栏 / 标题栏 / Suspense）由 `App.tsx` 统一提供，
 * 与内置页面处于同一套原生 UI 框架中。
 */
export default function PluginPageHost({ navKey }: { navKey: string }) {
  const pages = usePluginPages();
  const navigate = useNavigate();
  const page =
    pages.find((item) => item.navKey === navKey) ?? getPluginPageByNavKey(navKey);

  if (!page) {
    return (
      <div className="flex h-full min-h-[50vh] items-center justify-center p-6">
        <GlassCard className="glass-surface border border-separator/60 p-6 max-w-md space-y-4 text-center">
          <div className="text-base font-semibold text-foreground">插件页面不可用</div>
          <div className="text-xs text-muted">
            提供该页面的插件可能已被停用、卸载或加载失败。
          </div>
          <div className="flex justify-center">
            <GlassButton onClick={() => navigate("/")}>返回仪表板</GlassButton>
          </div>
        </GlassCard>
      </div>
    );
  }

  const PageComponent = page.component;
  return (
    <PluginErrorBoundary
      pluginId={page.pluginId}
      resetKey={page.pluginId}
    >
      <PageComponent
        pluginId={page.pluginId}
        pageId={page.id}
        api={hostApi}
      />
    </PluginErrorBoundary>
  );
}
