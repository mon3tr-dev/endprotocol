import { useState, useEffect, useRef, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { isTauri } from "@tauri-apps/api/core";
import { invoke } from "@tauri-apps/api/core";
import { Webview } from "@tauri-apps/api/webview";
import { LogicalPosition, LogicalSize } from "@tauri-apps/api/dpi";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import logger from "@/utils/logger";
import { getConfig } from "@/utils/configService";
import { isMobileApp } from "@/utils/platform";
import { isTrayAvailable } from "@/utils/trayService";
import { CloseConfirmDialog } from "@/components/close-confirm-dialog";
import {
  MinimizeIcon,
  MaximizeIcon,
  RestoreIcon,
  CloseIcon,
} from "@/components/ui/app-icon";
import { ExternalLinkIcon } from "@/components/icons";
import {
  isBrowserOpen,
  getInAppBrowserUrl,
  getInAppBrowserInject,
  closeInAppBrowser,
  subscribeInAppBrowser,
} from "@/stores/inAppBrowser";
import {
  browserGoBack,
  browserGoForward,
  browserReload,
  browserNavigate,
  browserEval,
  browserCurrentUrl,
  type BrowserPageLoadPayload,
} from "@/utils/browserViewService";
import { injectSklandWebSession, isSklandWebUrl } from "@/utils/sklandWebAuthService";

/** 子 Webview 的 label 前缀，后端 lib.rs 的 on_page_load 按此前缀过滤转发事件 */
const WEBVIEW_LABEL_PREFIX = "inapp-browser-";

/** label 递增序列：保证反复开合 / StrictMode 双挂载时，新实例不与仍在销毁中的旧实例撞 label */
let webviewSeq = 0;

/**
 * 工具栏高度（`h-11` = 44 逻辑像素）。
 *
 * 作为量不到工具栏时的兜底下限：原生子 Webview 永远画在 DOM 之上，一旦它的 y 落到
 * 工具栏区域，工具栏就直接看不见了，所以这里宁可硬编码也不能退回「不裁剪」。
 */
const TOOLBAR_MIN_HEIGHT = 44;

/**
 * 原生层底色：白色。
 *
 * 这是「页面未绘制区域」透出来的颜色，必须跟被加载站点的色调一致，而不是跟应用主题：
 * 多数站点（森空岛、鹰角官网等）不设 body 背景、正文是深色文字，若这里给深色底，
 * 未绘制区就变黑底配深色字，完全不可读。
 * Windows 上 alpha 非 0 时会被强制为 255（wry webview2/mod.rs），所以给不透明值。
 */
const WEBVIEW_BACKGROUND: [number, number, number, number] = [255, 255, 255, 255];

/** 一个原生 Webview 实例及其创建结果（create 是异步的，close 必须排在它之后） */
interface WebviewHandle {
  webview: Webview;
  /** create_webview 的 invoke 落定（成功或失败）后 resolve */
  settled: Promise<void>;
}

function originOf(value: string): string | null {
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

export function InAppBrowser() {
  const { t } = useTranslation();
  const [isOpen, setIsOpen] = useState(isBrowserOpen);
  const [url, setUrl] = useState(getInAppBrowserUrl);
  const [loading, setLoading] = useState(true);

  /** 原生 Webview 模式：占位容器 + 实例引用 */
  const containerRef = useRef<HTMLDivElement>(null);
  /**
   * 工具栏元素。原生子 Webview 永远画在 DOM 之上（z-index 对它无效），所以工具栏是否
   * 可见完全取决于 Webview 的矩形有没有压到它——这里量出工具栏下沿作为 y 的下限。
   */
  const toolbarRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<WebviewHandle | null>(null);
  /**
   * 待注入脚本（如云端网页登录态）：打开时记录，目标源首次加载完成后执行一次
   * 即清空。脚本自身需幂等（先比对再写），页面刷新不会重复注入。
   */
  const pendingInjectRef = useRef<{ script: string; origin: string } | null>(null);
  /** 已经注入过森空岛登录态的子 Webview label：每个原生实例只做一次，避免反复刷新 */
  const sklandInjectedRef = useRef<string | null>(null);
  /** 非 Tauri 环境（纯浏览器开发调试）的降级分支 */
  const iframeRef = useRef<HTMLIFrameElement>(null);

  const urlRef = useRef(url);
  urlRef.current = url;

  /* ---------- 窗口控制（覆盖层盖住标题栏后由本组件接管） ---------- */
  const [isMaximized, setIsMaximized] = useState(false);
  const [showCloseConfirm, setShowCloseConfirm] = useState(false);
  const [closeAction, setCloseAction] = useState<string>("ask");
  const [trayAvailable, setTrayAvailable] = useState(true);

  const checkMaximizedState = useCallback(async () => {
    try {
      setIsMaximized(await getCurrentWindow().isMaximized());
    } catch (error) {
      logger.error("Failed to check maximized state: " + error, "Browser");
    }
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    void checkMaximizedState();
    let unlistenResize: (() => void) | undefined;
    let unlistenMove: (() => void) | undefined;
    void listen("tauri://resize", () => void checkMaximizedState()).then(
      (u) => (unlistenResize = u),
    );
    void listen("tauri://move", () => void checkMaximizedState()).then(
      (u) => (unlistenMove = u),
    );
    return () => {
      unlistenResize?.();
      unlistenMove?.();
    };
  }, [checkMaximizedState]);

  useEffect(() => {
    if (!isTauri()) return;
    getConfig<string>("close_action").then((value) => {
      setCloseAction(value ?? "ask");
    });
    isTrayAvailable().then(setTrayAvailable);
  }, []);

  const handleWindowMinimize = useCallback(async () => {
    try {
      await invoke("minimize_window");
    } catch (error) {
      logger.error("Failed to minimize window: " + error, "Browser");
    }
  }, []);

  const handleWindowMaximize = useCallback(async () => {
    try {
      await invoke("toggle_maximize_window");
      window.setTimeout(() => void checkMaximizedState(), 100);
    } catch (error) {
      logger.error("Failed to toggle maximize: " + error, "Browser");
    }
  }, [checkMaximizedState]);

  const runCloseAction = useCallback(
    async (action: "close" | "minimize_to_tray") => {
      try {
        if (action === "minimize_to_tray" && trayAvailable) {
          await invoke("minimize_to_tray");
        } else {
          await invoke("app_quit");
        }
        const newAction = await getConfig<string>("close_action");
        if (newAction) setCloseAction(newAction);
      } catch (error) {
        logger.error("Failed to execute close action: " + error, "Browser");
      }
    },
    [trayAvailable],
  );

  const handleWindowClose = useCallback(async () => {
    try {
      // 无系统托盘时「最小化到托盘」没有意义：直接退出。
      if (!trayAvailable) {
        await invoke("app_quit");
        return;
      }
      if (closeAction === "ask") {
        setShowCloseConfirm(true);
      } else if (closeAction === "minimize_to_tray") {
        await invoke("minimize_to_tray");
      } else {
        await invoke("app_quit");
      }
    } catch (error) {
      logger.error("Failed to close window: " + error, "Browser");
    }
  }, [closeAction, trayAvailable]);

  /* ---------- store 订阅 ---------- */

  /** 就地导航（保留实例与历史），失败则销毁重建 */
  const navigateHandle = useCallback(
    async (handle: WebviewHandle, target: string) => {
      await handle.settled;
      if (handleRef.current !== handle) return;
      const result = await browserNavigate(handle.webview.label, target);
      if (result.ok || handleRef.current !== handle) return;
      logger.warn(
        `[browser] navigate failed, rebuilding webview: ${result.error}`,
      );
      destroyRef.current(handle);
      const next = createRef.current?.(target);
      if (next) handleRef.current = next;
    },
    [],
  );

  useEffect(() => {
    return subscribeInAppBrowser(() => {
      const open = isBrowserOpen();
      const u = getInAppBrowserUrl();
      // 关闭：先把原生子 Webview 真正 hide 掉、确认落定后，再 setState 让 React
      // 卸载 DOM 工具栏。原生层不受 React 生命周期约束，若只 fire-and-forget 一个
      // hide() 就立刻 setIsOpen(false)，React 卸载发生在下一帧、而 hide 的 IPC
      // 还在路上，就会出现「工具栏先没、网页内容卡一下才消失」。
      // 注意：hide() 需要 `core:webview:allow-webview-hide` 权限（capabilities/default.json），
      // 缺权限时会被 ACL 拒绝——这里 catch 住继续走原流程，最坏退化为旧行为。
      if (!open && handleRef.current) {
        pendingInjectRef.current = null;
        const handle = handleRef.current;
        void handle.webview
          .hide()
          .catch(() => {
            /* 未创建完 / 已销毁：destroyWebview 里还会再试一次 */
          })
          .finally(() => {
            // hide 往返期间用户又点了打开：open 分支已把状态刷新，丢弃这次过期关闭
            if (isBrowserOpen()) return;
            setIsOpen(false);
            setUrl(u);
            setLoading(true);
            urlRef.current = u;
          });
        return;
      }
      setIsOpen(open);
      setUrl(u);
      setLoading(true);
      // 打开/就地跳转时刷新待注入脚本（关闭或无 inject 即清空）
      const inject = open ? getInAppBrowserInject() : null;
      const injectOrigin = u ? originOf(u) : null;
      pendingInjectRef.current =
        inject && injectOrigin ? { script: inject.script, origin: injectOrigin } : null;
      // 浏览器已打开时再次跳转（点另一条公告）：就地导航，不重建生命周期
      if (open && u && u !== urlRef.current && handleRef.current) {
        void navigateHandle(handleRef.current, u);
      } else if (open && pendingInjectRef.current && handleRef.current) {
        // 地址未变、不会再触发 page-load：直接注入（脚本幂等，重复执行无副作用）
        const label = handleRef.current.webview.label;
        void browserEval(label, pendingInjectRef.current.script).then((result) => {
          if (result.ok) pendingInjectRef.current = null;
        });
      }
      urlRef.current = u;
    });
  }, [navigateHandle]);

  /* ============================================================
   * 原生 Webview：占位容器 + 动态创建 / 同步 / 销毁
   * ============================================================ */

  /**
   * 量出原生子 Webview 应该占据的矩形（视口 CSS 逻辑像素）。
   *
   * `getBoundingClientRect()` 是相对视口的逻辑像素；主窗口是无装饰窗口
   * （`decorations(false)`），视口左上角即窗口客户区左上角，因此可直接作为
   * Webview 相对宿主窗口的逻辑坐标传给 setPosition/setSize。
   *
   * 但这条等价关系只在「主 webview 铺满客户区、且两边像素换算完全一致」时成立。
   * 一旦客户区原点与视口原点对不上（窗口边框/阴影、DPI 缩放、布局尚未稳定时测量），
   * 偏差不是「整体错几像素」，而是原生层直接压到工具栏上方——原生子 Webview 永远
   * 画在 DOM 之上，z-index 拦不住它，表现就是「浏览器工具栏被刷新掉看不见了」。
   * 所以这里用工具栏实测下沿作为 y 的硬下限：宁可底部少画几像素，也绝不盖住工具栏。
   *
   * 创建与后续同步共用本函数，避免两条路径量出不同的矩形。
   */
  const measureBounds = useCallback(() => {
    const container = containerRef.current;
    if (!container) return null;
    const rect = container.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;

    // 工具栏下沿（视口逻辑像素）：原生层不得越过这条线。
    // 量不到时退回「窗口顶部 + 工具栏高度」这个硬下限，而不是不裁剪。
    const toolbarBottom =
      toolbarRef.current?.getBoundingClientRect().bottom ??
      TOOLBAR_MIN_HEIGHT;
    const y = Math.max(rect.top, toolbarBottom);
    return {
      x: Math.max(0, Math.round(rect.x)),
      y: Math.max(0, Math.round(y)),
      width: Math.max(1, Math.round(rect.width)),
      height: Math.max(1, Math.round(rect.bottom - y)),
    };
  }, []);

  const syncBounds = useCallback(async () => {
    const handle = handleRef.current;
    const bounds = measureBounds();
    if (!handle || !bounds) return;
    try {
      await handle.webview.setPosition(
        new LogicalPosition(bounds.x, bounds.y),
      );
      await handle.webview.setSize(
        new LogicalSize(bounds.width, bounds.height),
      );
      // 原生层矩形是「工具栏被盖住」这类问题的唯一变量，留一条 debug 便于事后定位
      logger.debug(
        `[browser] webview bounds ${bounds.x},${bounds.y} ${bounds.width}x${bounds.height}`,
      );
    } catch (error) {
      logger.warn(`[browser] syncBounds failed: ${String(error)}`);
    }
  }, [measureBounds]);

  /**
   * 创建子 Webview。
   *
   * `new Webview()` 内部只发出 `plugin:webview|create_webview` 就返回，创建结果
   * 通过本地事件 `tauri://created` / `tauri://error` 通知，所以这里把它包装成
   * settled promise，让销毁动作能排在创建之后。
   */
  const createWebview = useCallback(
    (target: string): WebviewHandle | null => {
      const bounds = measureBounds();
      if (!bounds || !target) return null;
      const label = `${WEBVIEW_LABEL_PREFIX}${++webviewSeq}`;

      const webview = new Webview(getCurrentWindow(), label, {
        url: target,
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
        backgroundColor: WEBVIEW_BACKGROUND,
        // 不抢焦点：否则原生层会夺走主窗口焦点，工具栏按钮无法点击
        focus: false,
      });

      const settled = new Promise<void>((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          resolve();
        };
        void webview
          .once("tauri://created", () => {
            logger.info(`[browser] webview ${label} created`);
            finish();
            if (handleRef.current?.webview === webview) void syncBounds();
          })
          .catch(finish);
        void webview
          .once("tauri://error", (event) => {
            logger.error(`[browser] webview ${label} create failed`, event?.payload);
            finish();
            if (handleRef.current?.webview === webview) setLoading(false);
          })
          .catch(finish);
      });

      return { webview, settled };
    },
    [syncBounds],
  );

  /**
   * 销毁实例。原生层不会随 React 卸载消失，必须显式 close()。
   *
   * 等 settled 落定再 close：否则创建还没完成时 close 会因 label 不存在而失败，
   * 创建随后成功就留下一个没人管的原生 webview（StrictMode 双挂载必踩）。
   *
   * @param handle 要销毁的实例；省略则销毁当前实例。传入时只在它仍是当前实例时
   *   才摘除引用，避免异步竞态下误关后来创建的新实例。
   */
  const destroyWebview = useCallback((handle?: WebviewHandle) => {
    const target = handle ?? handleRef.current;
    if (!target) return;
    if (handleRef.current === target) handleRef.current = null;

    // 先同步发出 hide()：DOM 工具栏随 React 卸载立刻消失，而原生层要等 close() 走完
    // IPC 才没，两者之间会留下「工具栏没了、网页还挂着」的空窗（看起来像卡一下）。
    // hide() 与 close() 不同，它不等 settled 也能发出；若实例尚未创建完则失败，
    // 无副作用——随后 settled 落定时 close() 仍会把它收掉。
    target.webview.hide().catch(() => {
      /* 未创建完 / 已销毁：忽略，交给下面的 close() */
    });

    void target.settled.then(async () => {
      try {
        await target.webview.close();
      } catch (error) {
        logger.warn(
          `[browser] close ${target.webview.label} failed: ${String(error)}`,
        );
      }
    });
  }, []);

  // navigateHandle 是稳定回调但引用 create/destroy，用 ref 打破循环依赖
  const createRef = useRef(createWebview);
  createRef.current = createWebview;
  const destroyRef = useRef(destroyWebview);
  destroyRef.current = destroyWebview;

  // 生命周期：isOpen 转 false（关闭或挂起）即销毁；转 true 则以当前 URL 创建。
  useEffect(() => {
    if (!isOpen || !isTauri()) return;

    const handle = createWebview(urlRef.current);
    if (!handle) return;
    handleRef.current = handle;

    const container = containerRef.current;
    const observer = container
      ? new ResizeObserver(() => void syncBounds())
      : null;
    observer?.observe(container!);
    // DPI 变化（拖到不同缩放率的显示器）时 ResizeObserver 不一定触发，resize 兜底
    const onWindowResize = () => void syncBounds();
    window.addEventListener("resize", onWindowResize);

    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", onWindowResize);
      destroyWebview();
    };
  }, [isOpen, createWebview, destroyWebview, syncBounds]);

  // loading 条出现/消失会改变占位容器的 top 与高度（它是容器的兄弟节点）。
  // ResizeObserver 只在尺寸变化时触发，这里显式跟着 loading 再同步一次，
  // 保证原生层矩形始终贴合最新布局，不会停留在旧位置上盖住工具栏。
  useEffect(() => {
    if (!handleRef.current) return;
    void syncBounds();
  }, [loading, syncBounds]);

  // loading / 地址显示：后端 on_page_load 桥接出来的 browser://page-load 事件。
  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | undefined;
    let disposed = false;

    void listen<BrowserPageLoadPayload>("browser://page-load", (event) => {
      const payload = event.payload;
      const handle = handleRef.current;
      if (!payload || !handle || payload.label !== handle.webview.label) return;
      if (payload.event === "started") {
        setLoading(true);
        void syncBounds();
        return;
      }
      setLoading(false);
      // 目标源加载完成：执行一次性注入脚本（如写入云端登录态后由脚本自行刷新）
      const inject = pendingInjectRef.current;
      if (inject && payload.url && originOf(payload.url) === inject.origin) {
        pendingInjectRef.current = null;
        void browserEval(payload.label, inject.script);
      }
      // 森空岛地址：登录态只能在页面内写（WebView2 的原生 cookie 接口拒绝跨 host），
      // 所以首屏必然以未登录渲染，这里让后端在页面里补写 cookie 并自动刷新一次。
      // 每个原生实例只试一次；同一 profile 内后续打开会命中后端的「已注入」分支，
      // 不再刷新。
      if (
        payload.url &&
        isSklandWebUrl(payload.url) &&
        sklandInjectedRef.current !== payload.label
      ) {
        sklandInjectedRef.current = payload.label;
        void injectSklandWebSession(payload.label);
      }
      // 加载完成后布局可能已经变化（loading 条收起、页面撑开滚动条），
      // 而原生层矩形不会自己跟随 DOM —— 这里主动重贴一次，避免它停在旧位置上
      // 盖住工具栏（工具栏是 DOM，原生子 Webview 永远画在它上面，z-index 无效）。
      void syncBounds();
      // 页面内跳转 / 重定向同步到地址显示（只读，不触发再导航）
      if (payload.url) {
        urlRef.current = payload.url;
        setUrl(payload.url);
      }
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [syncBounds]);

  /**
   * 地址栏点击时回读一次真实地址。
   *
   * on_page_load 只在顶层导航触发，SPA 用 history.pushState 换页不会有事件，
   * 地址显示就会停留在旧地址；点击时主动 pull 一次补上这个盲区。
   */
  const syncUrlFromWebview = useCallback(async () => {
    const handle = handleRef.current;
    if (!handle || !isTauri()) return;
    await handle.settled;
    const actual = await browserCurrentUrl(handle.webview.label);
    if (!actual) return;
    urlRef.current = actual;
    setUrl(actual);
  }, []);

  /* ---------- 工具栏动作 ---------- */

  const handleBack = useCallback(async () => {
    const handle = handleRef.current;
    if (handle) {
      await handle.settled;
      await browserGoBack(handle.webview.label);
      return;
    }
    try {
      iframeRef.current?.contentWindow?.history.back();
    } catch {
      // cross-origin
    }
  }, []);

  const handleForward = useCallback(async () => {
    const handle = handleRef.current;
    if (handle) {
      await handle.settled;
      await browserGoForward(handle.webview.label);
      return;
    }
    try {
      iframeRef.current?.contentWindow?.history.forward();
    } catch {
      // cross-origin
    }
  }, []);

  const handleRefresh = useCallback(async () => {
    const handle = handleRef.current;
    if (handle) {
      setLoading(true);
      await handle.settled;
      const result = await browserReload(handle.webview.label);
      // reload 不可用时兜底：就地重新导航
      if (!result.ok) {
        await browserNavigate(handle.webview.label, urlRef.current);
      }
      return;
    }
    if (iframeRef.current) {
      setLoading(true);
      iframeRef.current.src = url;
    }
  }, [url]);

  /** 用系统默认浏览器打开当前地址 */
  const handleOpenExternal = useCallback(async () => {
    if (!url) return;
    try {
      if (isTauri()) {
        await openUrl(url);
      } else {
        window.open(url, "_blank", "noopener,noreferrer");
      }
    } catch (error) {
      logger.error(`[browser] open external failed: ${String(error)}`);
    }
  }, [url]);

  const handleClose = useCallback(() => {
    closeInAppBrowser();
  }, []);

  if (!isOpen) return null;

  return (
    /*
     * `fixed` 而不是 `absolute`：本组件现在挂在 `layouts/dashboard.tsx` 的
     * fragment 里、三个前台分支之外，父级只有 `<></>`（无 `relative` 容器）。
     * `fixed` 直接以视口为参照，天然铺满整窗，也不受祖先 `transform`
     * 的影响（页面推移带 `transform` 会把 `absolute` 后代一起推走，
     * 而原生子 Webview 是按视口坐标贴图的，一推就错位）。
     *
     * `z-[400]`：必须高于所有弹层 —— 浏览器经常从弹窗/抽屉里被调起
     * （设置 → 账号 → 详情弹窗里点简介链接，`CustomModal` 是 `z-[100]`；
     * 启动设置 `z-[320]`；各类 `GlassAlertDialog` 覆盖到 `z-[300]`）。
     * 原来是 `z-40`，从弹窗里打开会被整层压死：工具栏看不见也关不掉，
     * 和「点了没反应」是同一个观感。上限避开 `tooltip z-[9000]`、
     * 下拉 `z-[9999]`、消息面板 `z-[10005]`、更新弹窗 `z-[10010]`、
     * 图片查看器 `z-[10020]` 这些真正「永远在最上」的层。
     *
     * 弹窗打开时整条工具栏要能被原生 Webview 之外的 DOM 覆盖，所以这里
     * 只让工具栏可点，`CloseConfirmDialog` 自己的 backdrop 会提到更高。
     */
    <div className="fixed inset-0 z-[400] flex flex-col">
      {/*
       * 玻璃工具栏：整条覆盖标题栏高度（h-11），空白区即窗口拖拽区。
       * 布局保持在 Webview 区域之外，避免被原生层覆盖。
       *
       * 拖拽用 Tauri 的 `data-tauri-drag-region`：`-webkit-app-region` 在 WebKitGTK
       * （Linux 发行版）上不生效，只有 Windows WebView2 123+ 支持。
       */}
      <div
        ref={toolbarRef}
        className="lg-regular h-11 flex items-center gap-1.5 pl-2 sm:pl-3 pr-2 shrink-0 rounded-none border-b border-separator/60"
        data-tauri-drag-region="deep"
      >
        {/* Back */}
        <button
          type="button"
          onClick={handleBack}
          className="w-9 h-9 sm:w-7 sm:h-7 flex items-center justify-center rounded-lg text-muted hover:text-foreground lg-hoverable transition-colors cursor-pointer shrink-0"
          title={t("browser.back", "Back")}
          aria-label={t("browser.back", "Back")}
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
          </svg>
        </button>

        {/* Forward */}
        <button
          type="button"
          onClick={handleForward}
          className="w-9 h-9 sm:w-7 sm:h-7 flex items-center justify-center rounded-lg text-muted hover:text-foreground lg-hoverable transition-colors cursor-pointer shrink-0"
          title={t("browser.forward", "Forward")}
          aria-label={t("browser.forward", "Forward")}
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
          </svg>
        </button>

        {/* Refresh —— 窄屏模式（仅 Android）隐藏：手机上「刷新」几乎用不上，
            而它会把地址栏挤到只剩几十像素（见上方工具栏注释）。桌面窗口拖窄
            不属于这种情况，刷新按钮必须保留。 */}
        <button
          type="button"
          onClick={handleRefresh}
          className="hidden wide:flex w-7 h-7 items-center justify-center rounded-lg text-muted hover:text-foreground lg-hoverable transition-colors cursor-pointer"
          title={t("browser.refresh", "Refresh")}
          aria-label={t("browser.refresh", "Refresh")}
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
          </svg>
        </button>

        {/* Open in external browser —— 窄屏模式（仅 Android）隐藏（同上） */}
        <button
          type="button"
          onClick={handleOpenExternal}
          className="hidden wide:flex w-7 h-7 items-center justify-center rounded-lg text-muted hover:text-foreground lg-hoverable transition-colors cursor-pointer"
          title={t("browser.open_in_browser", "Open in Browser")}
          aria-label={t("browser.open_in_browser", "Open in Browser")}
        >
          <ExternalLinkIcon size={14} />
        </button>

        {/* 地址显示：只读，点击回读真实地址 */}
        <div
          className="flex-1 flex items-center h-8 sm:h-7 px-2.5 rounded-lg lg-inset min-w-0"
          data-tauri-drag-region="false"
        >
          <svg className="w-3 h-3 text-muted shrink-0 mr-1.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 11c0 3.517-1.009 6.799-2.753 9.571m-3.44-2.04l.054-.09A13.916 13.916 0 008 11a4 4 0 118 0c0 1.017-.07 2.019-.203 3m-2.118 6.844A21.88 21.88 0 0015.171 17m3.839 1.132c.645-2.266.99-4.659.99-7.132A8 8 0 008 4.07M3 15.364c.64-1.319 1-2.8 1-4.364 0-1.457.39-2.823 1.07-4" />
          </svg>
          <input
            type="text"
            value={url}
            readOnly
            onClick={() => void syncUrlFromWebview()}
            title={url}
            className="flex-1 min-w-0 bg-transparent text-xs text-foreground outline-none cursor-default select-all"
          />
        </div>

        {/* Close browser */}
        <button
          type="button"
          onClick={handleClose}
          className="w-9 h-9 sm:w-7 sm:h-7 flex items-center justify-center rounded-lg text-muted hover:text-danger-text hover:bg-danger/10 transition-colors cursor-pointer mr-1 shrink-0"
          title={t("browser.close", "Close Browser")}
          aria-label={t("browser.close", "Close Browser")}
        >
          <CloseIcon size={14} />
        </button>

        {/* 窗口控制（接管被覆盖的标题栏）—— 仅桌面：
            移动端是全屏窗口，没有最小化 / 最大化 / 关闭的系统语义，
            生命周期由系统导航与最近任务负责。 */}
        {isTauri() && !isMobileApp() && (
          <div
            className="flex items-center rounded-xl overflow-hidden lg-control border border-separator/60"
            data-tauri-drag-region="false"
          >
            <button
              type="button"
              onClick={handleWindowMinimize}
              aria-label={t("browser.minimize", "Minimize")}
              className="flex h-7 w-8 items-center justify-center rounded-l-xl text-muted transition-all duration-200 lg-hoverable hover:text-foreground hover:scale-105 active:scale-95 cursor-pointer"
            >
              <MinimizeIcon size={14} />
            </button>
            <button
              type="button"
              onClick={handleWindowMaximize}
              aria-label={isMaximized ? t("browser.restore", "Restore") : t("browser.maximize", "Maximize")}
              className="flex h-7 w-8 items-center justify-center text-muted transition-all duration-200 lg-hoverable hover:text-foreground hover:scale-105 active:scale-95 cursor-pointer"
            >
              {isMaximized ? <RestoreIcon size={14} /> : <MaximizeIcon size={14} />}
            </button>
            <button
              type="button"
              onClick={handleWindowClose}
              aria-label={t("browser.quit_window", "Close Window")}
              className="flex h-7 w-8 items-center justify-center rounded-r-xl text-muted transition-all duration-200 hover:bg-danger/20 hover:text-danger-text hover:scale-105 active:scale-95 cursor-pointer"
            >
              <CloseIcon size={14} />
            </button>
          </div>
        )}
      </div>

      {/* Loading bar */}
      {loading && (
        <div className="h-0.5 bg-primary/20 shrink-0 overflow-hidden">
          <div className="h-full bg-primary animate-pulse w-full" />
        </div>
      )}

      {/*
       * Webview 占位容器：Tauri 下由原生子 Webview 精确覆盖这块矩形；
       * 非 Tauri（纯浏览器 `npm run dev`）下渲染 iframe 降级，保证开发页面可跑。
       */}
      <div ref={containerRef} className="flex-1 w-full relative bg-white">
        {!isTauri() && (
          <iframe
            ref={iframeRef}
            src={url}
            className="absolute inset-0 w-full h-full border-none bg-white"
            onLoad={() => setLoading(false)}
            sandbox="allow-same-origin allow-scripts allow-popups allow-forms allow-modals allow-downloads"
            title="In-app browser"
          />
        )}
      </div>

      <CloseConfirmDialog
        isOpen={showCloseConfirm}
        onOpenChange={setShowCloseConfirm}
        onConfirm={runCloseAction}
        allowMinimize={trayAvailable}
      />
    </div>
  );
}
