import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export interface HorizontalScrollProxyProps {
  /** 真正的横向滚动容器（卡片网格） */
  target: React.RefObject<HTMLElement | null>;
  /** 被代理的滚动容器的 id（供 `aria-controls` 关联） */
  targetId?: string;
}

/** 布局里预留的滚动条槽位（见 `layouts/dashboard.tsx`） */
const SLOT_ID = "dashboard-hscroll-slot";

/**
 * 把卡片网格的横向滚动条「搬」到 `<main>` 底边那条独立槽位里。
 *
 * **为什么不直接在网格容器上显示原生横条**：网格高约 1400px，原生横条画在
 * **它自己的底边**上 —— 必须先把整页纵向滚到最底才看得见，等于没有。
 *
 * **为什么不用 sticky 悬浮条**：悬浮条压在卡片内容上、不占布局位置，与侧边那条
 * 纵向细滚动条（永远占着容器右下角一条边、四周有留白）不是一套观感。
 *
 * **做法**：布局在 `<main>` 之后留了一条独立占位的槽（`#dashboard-hscroll-slot`），
 * 这里用 portal 塞一个**真的原生横向滚动容器**进去 —— 不是自绘皮，`data-ovs`
 * 让它直接套用 `globals.css` 里纵向条那同一组 `--lg-scrollbar-*` 变量，
 * 因此粗细、颜色、圆角、留白全部一致；滚轮 / 拖拽 / 触屏手感也是浏览器原生实现。
 *
 * 两边 `scrollLeft` 双向同步：拖代理条 → 网格滚；拖网格（触屏滑动）→ 代理条跟。
 */
export function HorizontalScrollProxy({
  target,
  targetId,
}: HorizontalScrollProxyProps) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const proxyRef = useRef<HTMLDivElement | null>(null);
  const spacerRef = useRef<HTMLDivElement | null>(null);
  const [visible, setVisible] = useState(false);
  /** 防止两个 scroll 事件互相触发形成回环 */
  const syncing = useRef(false);

  // 槽位由 DashboardLayout 渲染，可能晚于本组件一次提交出现（路由懒加载），
  // 所以挂载后查一次、再用 MutationObserver 兜住后来才挂上的情况。
  useEffect(() => {
    const find = () => document.getElementById(SLOT_ID);
    const initial = find();
    if (initial) {
      setSlot(initial);
      return;
    }
    const observer = new MutationObserver(() => {
      const el = find();
      if (el) {
        setSlot(el);
        observer.disconnect();
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const el = target.current;
    const proxy = proxyRef.current;
    const spacer = spacerRef.current;
    if (!el || !proxy || !spacer) return;

    const syncSize = () => {
      spacer.style.width = `${el.scrollWidth}px`;
      setVisible(el.scrollWidth - el.clientWidth > 1);
    };

    const fromTarget = () => {
      if (syncing.current) return;
      syncing.current = true;
      proxy.scrollLeft = el.scrollLeft;
      syncing.current = false;
    };

    const fromProxy = () => {
      if (syncing.current) return;
      syncing.current = true;
      el.scrollLeft = proxy.scrollLeft;
      syncing.current = false;
    };

    syncSize();
    fromTarget();

    el.addEventListener("scroll", fromTarget, { passive: true });
    proxy.addEventListener("scroll", fromProxy, { passive: true });

    // 容器缩放、卡片增删 / 拖到更右的列都会改变 scrollWidth
    const observer = new ResizeObserver(syncSize);
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    window.addEventListener("resize", syncSize);

    return () => {
      el.removeEventListener("scroll", fromTarget);
      proxy.removeEventListener("scroll", fromProxy);
      observer.disconnect();
      window.removeEventListener("resize", syncSize);
    };
  }, [target, slot]);

  if (!slot) return null;

  return createPortal(
    // 外观来源只有 `data-ovs` 一条：与侧边纵向细滚动条同一组 CSS 变量。
    // `scrollbar-gutter: stable` 让条始终占位，内容宽度不会因滚动条出现而跳。
    <div
      ref={proxyRef}
      data-ovs=""
      id={`${targetId ?? "hscroll"}-proxy`}
      aria-controls={targetId}
      tabIndex={-1}
      aria-hidden={!visible}
      className="overflow-x-scroll overflow-y-hidden"
      style={{
        display: visible ? "block" : "none",
        scrollbarGutter: "stable",
      }}
    >
      {/* 1px 高的占位块：容器高度 = 1px 内容 + 8px 滚动条，条独占这一行 */}
      <div ref={spacerRef} style={{ height: 1 }} />
    </div>,
    slot,
  );
}

export default HorizontalScrollProxy;
