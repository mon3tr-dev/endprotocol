import { useRef } from "react";
import { Img } from "@/utils/imageLoader";
import type { CharacterItem } from "@/types/charDetail";
import { professionIconUrl, propertyIconUrl } from "./constants";

export function OperatorCard({
  char,
  isPinned,
  onOpenDetail,
  onDragMouseDown,
}: {
  char: CharacterItem;
  isPinned: boolean;
  onOpenDetail: () => void;
  onDragMouseDown: (charId: string, e: React.MouseEvent) => void;
}) {
  const data = char.charData;
  const coverUrl = data.illustrationUrl || data.avatarRtUrl || data.avatarSqUrl;
  const rarityValue = data.rarity.value;
  const lineColor = rarityLineColorLocal(rarityValue);
  const isDraggingRef = useRef(false);

  return (
    <div
      className={`group relative aspect-[3/4] rounded-lg overflow-hidden border glass-surface cursor-pointer transition-all duration-200
        ${isPinned ? "border-blue-500 ring-1 ring-blue-500/40" : "border-separator hover:border-blue-400/60 hover:shadow-md"}`}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => {
        isDraggingRef.current = false;
        onDragMouseDown(char.charData.id, e);
        const checkMove = () => {
          isDraggingRef.current = true;
          document.removeEventListener("mousemove", checkMove);
        };
        document.addEventListener("mousemove", checkMove);
        document.addEventListener(
          "mouseup",
          () => document.removeEventListener("mousemove", checkMove),
          { once: true },
        );
      }}
      onDragStart={(e) => e.preventDefault()}
      onClick={(e) => {
        if (isDraggingRef.current) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        onOpenDetail();
      }}
    >
      {/* 全幅立绘（走 imageCacheManager 转 blob URL，object-cover 铺满） */}
      <Img
        src={coverUrl}
        alt={data.name}
        className="absolute inset-0 w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
        loading="lazy"
        draggable={false}
      />
      {/* 顶部轻微渐变（角标可读） */}
      <div className="absolute inset-x-0 top-0 h-1/5 bg-gradient-to-b from-black/55 to-transparent pointer-events-none" />

      {/* 左上：profession + property 图标，垂直堆叠，无底 */}
      <div className="absolute top-1.5 left-1.5 z-10 flex flex-col gap-0.5">
        <img
          src={professionIconUrl(data.profession.key)}
          alt={data.profession.value}
          title={data.profession.value}
          className="w-6 h-6 object-contain drop-shadow-[0_1px_1px_rgba(0,0,0,0.6)]"
          onError={(e) => {
            (e.currentTarget as HTMLImageElement).style.visibility = "hidden";
          }}
        />
        <img
          src={propertyIconUrl(data.property.key)}
          alt={data.property.value}
          title={data.property.value}
          className="w-6 h-6 object-contain drop-shadow-[0_1px_1px_rgba(0,0,0,0.6)]"
          onError={(e) => {
            (e.currentTarget as HTMLImageElement).style.visibility = "hidden";
          }}
        />
      </div>

      {/* 右上：已选中状态指示 */}
      <div className="absolute top-1.5 right-1.5 z-10">
        {isPinned && (
          <div
            className="w-2.5 h-2.5 rounded-full bg-blue-500 shadow-[0_0_6px_rgba(59,130,246,0.85)]"
            title="Pinned"
          />
        )}
      </div>

      {/* 右下：potential 图标（potential 为 0 时不显示） */}
      {char.potentialLevel != null && char.potentialLevel > 0 && (
        <div className="absolute bottom-[33px] right-1.5 z-10">
          <img
            src={`/assets/icons/potential/potential_${char.potentialLevel}.png`}
            alt=""
            className="w-7 h-7 object-contain drop-shadow-[0_1px_1px_rgba(0,0,0,0.6)]"
          />
        </div>
      )}

      {/* 底栏：透明 + 名字 + 稀有度色条 */}
      <div className="absolute inset-x-0 bottom-0 z-10">
        <div className="px-2 py-1 flex items-center gap-1.5">
          <div className="flex items-center gap-1 shrink-0">
            {char.evolvePhase != null && (
              <img
                src={`/assets/icons/evolve/phase-${char.evolvePhase}.png`}
                alt=""
                className="w-5 h-5 object-contain"
              />
            )}
            {char.level != null && (
              <span className="text-xs font-bold text-gray-800 drop-shadow-[0_1px_1px_rgba(255,255,255,0.5)]">
                Lv.{char.level}
              </span>
            )}
          </div>
          <span className="flex-1 min-w-0 text-sm font-medium text-black dark:text-white truncate text-right">
            {data.name}
          </span>
        </div>
        <div
          style={{ borderBottom: "3px solid " + lineColor, width: "100%" }}
        />
      </div>
    </div>
  );
}

// 模块级稀有度色条（与 OperatorCard 同源；后续可提取共享）
export function rarityLineColorLocal(value: string): string {
  switch (value) {
    case "6":
      return "#ff7100";
    case "5":
      return "#ffcc00";
    case "4":
      return "#b380ff";
    default:
      return "transparent";
  }
}
