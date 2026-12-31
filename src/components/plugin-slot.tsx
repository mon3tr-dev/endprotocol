import { usePluginSlotItems } from "@/plugins/registry";
import { hostApi } from "@/plugins/hostApi";
import { PluginErrorBoundary } from "@/components/plugin-error-boundary";

/**
 * 插件槽位：宿主在固定位置预留扩展点（如设置页底部 `settings.sections`），
 * 插件通过 `ctx.registerSlot({ slot, component })` 挂载自定义 UI。
 * 插件禁用/卸载后槽位注册随之销毁，注入内容会立即消失。
 */
export function PluginSlot({
  name,
  props,
  className,
}: {
  name: string;
  props?: Record<string, unknown>;
  className?: string;
}) {
  const items = usePluginSlotItems(name);
  if (items.length === 0) return null;
  return (
    <div className={className ?? "space-y-4"}>
      {items.map((item) => {
        const Component = item.component;
        return (
          <PluginErrorBoundary
            key={`${item.pluginId}:${item.id}`}
            pluginId={item.pluginId}
            resetKey={`${item.pluginId}:${item.id}`}
          >
            <Component
              pluginId={item.pluginId}
              api={hostApi}
              props={{ ...item.props, ...props }}
            />
          </PluginErrorBoundary>
        );
      })}
    </div>
  );
}
