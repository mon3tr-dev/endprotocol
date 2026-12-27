import { Component, type ReactNode } from "react";

import { GlassButton, GlassCard } from "@/components/ui/glass";

interface PluginErrorBoundaryProps {
  /** 插件 id（用于兜底文案） */
  pluginId?: string;
  /** 出错时的自定义兜底；不传使用通用卡片 */
  fallback?: (error: Error, reset: () => void) => ReactNode;
  /** 用于在插件热重载 / 页面切换时重置错误状态 */
  resetKey?: string;
  children: ReactNode;
}

interface PluginErrorBoundaryState {
  error: Error | null;
}

/**
 * 插件 UI 错误边界：单个插件组件崩溃只影响它自己，不会带崩整个页面。
 */
export class PluginErrorBoundary extends Component<
  PluginErrorBoundaryProps,
  PluginErrorBoundaryState
> {
  state: PluginErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): PluginErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error("[plugins] component crashed:", error);
  }

  componentDidUpdate(prevProps: PluginErrorBoundaryProps) {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  reset = () => {
    this.setState({ error: null });
  };

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (this.props.fallback) return this.props.fallback(error, this.reset);
    return (
      <GlassCard className="p-4 glass-surface border border-danger/40 space-y-2">
        <div className="text-sm font-semibold text-danger-text">
          插件组件运行出错
        </div>
        <div className="text-xs text-muted break-words">
          {this.props.pluginId ? `插件：${this.props.pluginId} · ` : ""}
          {error.message}
        </div>
        <GlassButton size="sm" variant="secondary" onClick={this.reset}>
          重试
        </GlassButton>
      </GlassCard>
    );
  }
}
