import { useCallback, useEffect, useState } from "react";
import { UpdateDialog } from "@/components/update-dialog";
import { isAndroidApp, isMobileApp } from "@/utils/platform";

/**
 * 全局「应用更新」对话框宿主。
 *
 * ⚠️ 为什么必须全局挂载（不要再放回 `pages/settings.tsx`）。
 *
 * 更新弹窗有两个入口：
 *   1. 设置页「更新到 vX」按钮（页面内，天然可用）；
 *   2. **消息中心的「立即更新」按钮**（`updateService.addUpdateMessage` 的动作）。
 *
 * 早先 `UpdateDialog` 与 `openUpdateDialog` 的事件监听都只写在设置页里，
 * 而消息中心（标题栏铃铛 / `AppInfoDrawer`）是**全局**的。于是：
 *   - 在首页点「立即更新」→ 事件照常派发，但设置页没挂载 → 没有监听者 → 无反应；
 *   - 设置页也做了懒加载，第一次进设置前同样没有监听者。
 *
 * 路由是逐个挂载 `DashboardLayout` 的（见 `App.tsx`），设置页离开即卸载，
 * 所以监听器不能跟着页面走。这里把宿主挂到 `Provider`（`App` 之外的一层），
 * 页面切换、状态恢复都不影响它。
 *
 * 平台门控与设置页保持一致：桌面走 Tauri updater，Android 下载 APK 交给系统
 * 安装器，iOS 不提供更新入口（`supportsUpdateChecks` 语义相同）。
 */
export function UpdateDialogHost() {
  const supportsUpdateChecks = !isMobileApp() || isAndroidApp();
  const [isOpen, setIsOpen] = useState(false);

  useEffect(() => {
    if (!supportsUpdateChecks) return;
    // 消息里的动作最终派发这个 CustomEvent（见 updateService.openUpdateDialog）。
    const handler = () => setIsOpen(true);
    window.addEventListener("openUpdateDialog", handler);
    return () => window.removeEventListener("openUpdateDialog", handler);
  }, [supportsUpdateChecks]);

  const handleOpenChange = useCallback((open: boolean) => setIsOpen(open), []);

  if (!supportsUpdateChecks) return null;

  return <UpdateDialog isOpen={isOpen} onOpenChange={handleOpenChange} />;
}
