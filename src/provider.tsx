import { ErrorBoundary } from "@/components/ui/error-boundary";
import { GlobalErrorFallback } from "@/components/ui/global-error-fallback";
import { ConfirmDialogHost } from "@/components/ui/confirm-dialog";
import { CrashReportHost } from "@/components/crash-report-host";
import { UpdateDialogHost } from "@/components/update-dialog-host";
import { AnnouncementHost } from "@/components/announcement-host";
import { NativeTooltipHost } from "@/components/native-tooltip-host";
import { PluginSlot } from "@/components/plugin-slot";

interface ProviderProps {
  children: React.ReactNode;
}

export function Provider({ children }: ProviderProps) {
  return (
    <ErrorBoundary
      fallback={(error) => <GlobalErrorFallback error={error} />}
    >
      <ConfirmDialogHost />
      <CrashReportHost />
      {/* 全局更新弹窗：消息中心的「立即更新」不依赖任何页面是否已挂载 */}
      <UpdateDialogHost />
      {/* 全局 urgent 公告弹窗：与更新弹窗同理，独立于路由存活 */}
      <AnnouncementHost />
      {/* 全局接管原生 title 提示，统一渲染玻璃气泡 */}
      <NativeTooltipHost />
      {/* 抽卡自动同步冲突裁决：后台循环在任何页面发现分歧都要弹窗，不依赖云端页挂载 */}
      <PluginSlot name="app.global" className="contents" />
      {children}
    </ErrorBoundary>
  );
}
