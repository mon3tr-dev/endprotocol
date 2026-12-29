import { useEffect, useRef, useState } from "react";
import * as echarts from "echarts/core";
import { BarChart, LineChart, PieChart } from "echarts/charts";
import {
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  TooltipComponent,
} from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import type { EChartsOption } from "echarts";

echarts.use([
  BarChart,
  LineChart,
  PieChart,
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  TooltipComponent,
  CanvasRenderer,
]);

export function cssVar(name: string, fallback: string): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

/** 主题切换计数：图表 option 里的 cssVar 取色需依赖它重算。 */
export function useThemeTick(): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const handler = () => setTick((value) => value + 1);
    window.addEventListener("themeChange", handler);
    return () => window.removeEventListener("themeChange", handler);
  }, []);
  return tick;
}

/**
 * 声明式 echarts 容器：option 变化时增量下发，主题切换时整实例重建，
 * ResizeObserver 合并到下一帧执行 resize（与 gacha-stat-charts 同一套约定）。
 */
export function EChart({
  option,
  className,
  style,
  onEvents,
}: {
  option: EChartsOption;
  className?: string;
  style?: React.CSSProperties;
  /** echarts 事件名 -> 处理器（如 `click`），随组件重渲染刷新引用。 */
  onEvents?: Record<string, (params: any) => void>;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<ReturnType<typeof echarts.init> | null>(null);
  const eventsRef = useRef(onEvents);
  eventsRef.current = onEvents;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const chart = echarts.init(el);
    chartRef.current = chart;
    let frame = 0;
    let lastW = 0;
    let lastH = 0;
    const applyResize = () => {
      frame = 0;
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (w === lastW && h === lastH) return;
      lastW = w;
      lastH = h;
      chart.resize();
    };
    const ro = new ResizeObserver(() => {
      if (frame) return;
      frame = window.requestAnimationFrame(applyResize);
    });
    ro.observe(el);
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      ro.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    chartRef.current?.setOption(option, true);
  }, [option]);

  // 事件名列表由调用方保持稳定（useMemo 的 onEvents），处理器经 ref 转发
  const eventNames = onEvents ? Object.keys(onEvents).join(",") : "";
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !eventNames) return;
    for (const name of eventNames.split(",")) {
      chart.on(name, (params: any) => eventsRef.current?.[name]?.(params));
    }
    return () => {
      const instance = chartRef.current;
      if (!instance) return;
      for (const name of eventNames.split(",")) instance.off(name);
    };
  }, [eventNames]);

  return <div ref={containerRef} className={className} style={style} />;
}
