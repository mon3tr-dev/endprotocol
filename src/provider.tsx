import { ErrorBoundary } from "@/components/ui/error-boundary";
import { GlobalErrorFallback } from "@/components/ui/global-error-fallback";
import { GlobalAlertHost } from "@/components/ui/global-alert";
import { ConfirmDialogHost } from "@/components/ui/confirm-dialog";
import { CrashReportHost } from "@/components/crash-report-host";
import { UpdateDialogHost } from "@/components/update-dialog-host";

interface ProviderProps {
  children: React.ReactNode;
}

export function Provider({ children }: ProviderProps) {
  return (
    <ErrorBoundary
      fallback={(error) => <GlobalErrorFallback error={error} />}
    >
      <GlobalAlertHost />
      <ConfirmDialogHost />
      <CrashReportHost />
      {/* 全局更新弹窗：消息中心的「立即更新」不依赖任何页面是否已挂载 */}
      <UpdateDialogHost />
      {children}
    </ErrorBoundary>
  );
}
