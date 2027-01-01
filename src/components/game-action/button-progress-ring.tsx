import { useLayoutEffect, useRef, useState } from "react";

/** 环绕按钮描边显示下载进度，从按钮正上方开始顺时针绘制。
 *
 * 环必须贴着按钮的胶囊轮廓：`preserveAspectRatio="none"` 下的椭圆会被按
 * 按钮宽高非等比拉伸，越靠两端越向里收（44px 高、150px 宽的按钮上，
 * 圆角起点处就已内缩约 8px），画出来是一圈"橄榄形"，和按钮边缘对不上。
 * 所以这里量出按钮实际尺寸，按同一尺寸画圆角矩形路径（rx = 高度一半即胶囊），
 * 路径起点落在正上方中央，配合 `pathLength` 归一化让 `strokeDashoffset`
 * 始终等于剩余百分比。 */
export function ButtonProgressRing({ progress }: { progress: number }) {
  const percent = Math.max(0, Math.min(100, progress));
  const svgRef = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });

  // 按钮宽度随文案变化（「安装中…」↔「取消下载」），尺寸变了环要跟着重画
  useLayoutEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const measure = () => {
      const { width, height } = el.getBoundingClientRect();
      if (width <= 0 || height <= 0) return;
      setSize((prev) =>
        prev.w === width && prev.h === height ? prev : { w: width, h: height },
      );
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const w = size.w;
  const h = size.h;
  // 笔画外沿留 1px，正好压在按钮自身的 hairline 描边上
  const inset = 1;
  const r = Math.max(0, (h - inset * 2) / 2);
  const d =
    w > 0 && h > 0
      ? `M ${w / 2} ${inset} L ${w - inset - r} ${inset} ` +
        `A ${r} ${r} 0 0 1 ${w - inset - r} ${h - inset} ` +
        `L ${inset + r} ${h - inset} ` +
        `A ${r} ${r} 0 0 1 ${inset + r} ${inset} Z`
      : "";

  return (
    <svg
      ref={svgRef}
      aria-hidden="true"
      className="absolute inset-0 z-20 h-full w-full pointer-events-none text-primary"
      viewBox={`0 0 ${w || 100} ${h || 100}`}
    >
      {d && (
        <>
          <path
            d={d}
            fill="none"
            stroke="currentColor"
            strokeOpacity="0.2"
            strokeWidth="2"
          />
          <path
            d={d}
            fill="none"
            stroke="currentColor"
            strokeLinecap="round"
            strokeWidth="2"
            pathLength="100"
            strokeDasharray="100"
            strokeDashoffset={100 - percent}
            className="transition-[stroke-dashoffset] duration-300"
          />
        </>
      )}
    </svg>
  );
}
