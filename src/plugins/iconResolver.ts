import { createElement, type ComponentType } from "react";

import * as icons from "@/components/icons";
import * as appIcons from "@/components/ui/app-icon";

type IconComponent = ComponentType<{ className?: string; size?: number }>;

const registry: Record<string, IconComponent> = {};

/** 函数组件与 `React.forwardRef` / `React.memo` 返回的组件对象都算图标组件。 */
function isIconComponent(value: unknown): boolean {
  return (
    typeof value === "function" ||
    (typeof value === "object" &&
      value !== null &&
      "$$typeof" in (value as Record<string, unknown>))
  );
}

function registerAll(source: Record<string, any>) {
  for (const [key, value] of Object.entries(source)) {
    if (!isIconComponent(value)) continue;
    registry[key] = value as IconComponent;
    // `ChartIcon` → `Chart`
    if (key.endsWith("Icon") && key.length > 4) {
      const short = key.slice(0, -4);
      if (!registry[short]) registry[short] = value as IconComponent;
    }
  }
}

registerAll(icons as Record<string, any>);
registerAll(appIcons as Record<string, any>);

function createImageIcon(url: string): IconComponent {
  return function PluginImageIcon({ className, size }: { className?: string; size?: number }) {
    return createElement("img", {
      src: url,
      alt: "",
      className,
      width: size,
      height: size,
      draggable: false,
    });
  };
}

/**
 * 把插件页面声明的图标（宿主图标名字符串、图片 URL/data URL 或 React 组件）解析成图标组件。
 * 未知名字回退到插件拼图图标。
 */
export function resolvePluginIcon(
  icon?: string | ComponentType<any>,
): IconComponent {
  if (isIconComponent(icon)) return icon as IconComponent;
  if (typeof icon === "string" && icon.trim()) {
    const name = icon.trim();
    if (/^(\/|https?:\/\/|data:image\/)/i.test(name)) {
      return createImageIcon(name);
    }
    if (registry[name]) return registry[name];
    const withIcon = `${name}Icon`;
    if (registry[withIcon]) return registry[withIcon];
    const lower = name.toLowerCase();
    for (const [key, value] of Object.entries(registry)) {
      if (key.toLowerCase() === lower) return value;
    }
  }
  return (icons.PluginIcon ?? icons.SettingsIcon) as IconComponent;
}
