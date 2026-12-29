import { ErrorBoundary } from "@/components/ui/error-boundary";
import { GlobalErrorFallback } from "@/components/ui/global-error-fallback";
import { ConfirmDialogHost } from "@/components/ui/confirm-dialog";
import { CrashReportHost } from "@/components/crash-report-host";
import { UpdateDialogHost } from "@/components/update-dialog-host";
import { AnnouncementHost } from "@/components/announcement-host";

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
      {children}
    </ErrorBoundary>
  );
}
