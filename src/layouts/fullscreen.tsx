import { Suspense } from "react";

import { CustomTitlebar } from "@/components/custom-titlebar";
import { InAppBrowser } from "@/components/in-app-browser";
import { GlassProgressCircle } from "@/components/ui/glass";

interface FullscreenLayoutProps {
  children: React.ReactNode;
  /**
   * 页面自带左侧栏的宽度（CSS 长度，如 `16rem`）。传入时给磨砂层挂上
   * `frost-with-sidebar` 并写入 `--frost-sidebar-w`，让横向遮罩覆盖到侧栏宽度
   * （与 `DashboardLayout` 的侧栏磨砂同源）。值必须与页面侧栏实际宽度一致；
   * 页面没有左侧栏时不要传，否则左侧会多出一条只有磨砂没有内容的竖带。
   */
  frostSidebarWidth?: string;
}

/**
 * 全屏页面外壳（当前用于 `/marketplace` 插件市场页）。
 *
 * 与 `DashboardLayout` 平级的独立前台：**不渲染**应用侧边栏、移动端底部导航与
 * 页面内边距，整窗空间完全交给页面自己支配（对标 Qoder 的全屏插件市场）。
 *
 * 但窗口级能力不能丢，所以仍复用数据模式那套背景层（壁纸挂载点 / 磨砂 / 压暗）：
 *  - 页面自带左侧栏时传 `frostSidebarWidth`，磨砂层才有侧栏那半条横向遮罩；
 *  - 桌面端保留 `CustomTitlebar`（拖拽区 + 窗口控制按钮；窄屏没有窗口按钮，
 *    由 `main` 的 `narrow:pt-[var(--safe-area-top)]` 让开状态栏）；
 *  - `InAppBrowser` 必须挂在这里：页面里的 `openInAppBrowser` 依赖它才会显示；
 *  - `Suspense` 兜住路由懒加载（原先是 `DashboardLayout` 提供，脱离后要自带）。
 */
export default function FullscreenLayout({
  children,
  frostSidebarWidth,
}: FullscreenLayoutProps) {
  return (
    <>
      <div className="relative flex h-screen flex-col">
        <div className="dashboard-background" aria-hidden="true" />
        <div
          className={
            frostSidebarWidth
              ? "frost-main frost-with-sidebar"
              : "frost-main"
          }
          style={
            frostSidebarWidth
              ? ({ "--frost-sidebar-w": frostSidebarWidth } as React.CSSProperties)
              : undefined
          }
          aria-hidden="true"
        />
        <div className="dashboard-veil" aria-hidden="true" />

        <div className="hidden wide:block">
          <CustomTitlebar />
        </div>

        <div className="relative z-10 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <main
            data-guide="page-content"
            className="flex min-h-0 flex-1 flex-col overflow-hidden narrow:pt-[var(--safe-area-top)]"
          >
            <Suspense
              fallback={
                <div className="flex flex-1 items-center justify-center">
                  <GlassProgressCircle
                    isIndeterminate
                    size="lg"
                    aria-label="Loading"
                  >
                    <GlassProgressCircle.Track>
                      <GlassProgressCircle.TrackCircle />
                      <GlassProgressCircle.FillCircle />
                    </GlassProgressCircle.Track>
                  </GlassProgressCircle>
                </div>
              }
            >
              {children}
            </Suspense>
          </main>
        </div>
      </div>
      <InAppBrowser />
    </>
  );
}
