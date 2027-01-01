import { useState, useEffect, useCallback, useId, useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  useSensor,
  useSensors,
  useDraggable,
  type DragStartEvent,
  type DragEndEvent,
  type DragMoveEvent,
} from "@dnd-kit/core";
import { GlassProgressCircle } from "@/components/ui/glass";
import { MorphIcon } from "morphicons/react";
import { MapPin, TriangleAlert } from "lucide";
import { CardConfig } from "@/types/dashboard";
import { updateCardLayout } from "@/utils/dashboardConfig";
import { useLongPressDrag } from "@/hooks/useLongPressDrag";
import logger from "@/utils/logger";
import { loadAllCards } from "./registry/loader";
import { CardContextMenu, type ContextMenuItem } from "./card-context-menu";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { HorizontalScrollProxy } from "@/components/ui/horizontal-scroll-proxy";
import { isNarrowLayout } from "@/utils/platform";

// Grid configuration
//
// 网格列的基准宽度（px）。布局坐标、拖拽吸附、卡片尺寸全部以它为单位，
// 与视口无关 —— 卡片的位置是持久化的，不能随窗口宽度漂移。
//
// **格子恒为 1:1，不随容器缩放**。布局比容器宽时由网格外层的横向滚动容器
// 承担（见 `CardContainer` 渲染处的 `overflow-x-auto`），而不是把卡片缩小；
// 缩放会让 12 列布局在 1200px 窗口里被压到 69%，卡片肉眼可见地变小。
const GRID_SIZE = 100; // Each grid cell is 100x100 pixels

// 窄屏模式（Android）下改为**单列纵向堆叠**（见 `CardContainer` 的
// `isNarrow`）：卡片宽度撑满内容区、高度按原网格行数换算，因此手机上
// 永远只有纵向滚动，没有横向溢出。
//
// ⚠️ 堆叠判据是**操作系统**（`isNarrowLayout()`，仅 Android），不是视口宽度。
// 桌面端即使把窗口拖窄也是「画布变小」，仍保持可拖拽的绝对定位网格
// （超出部分横向滚动），而不是切成单列 ——
// 单列堆叠没有拖拽编辑，桌面用户会突然失去布局编辑能力。

// Generate SVG grid pattern with dashed lines (uses default token)
const generateGridSVG = (isDragging: boolean) => {
  const opacity = isDragging ? 0.3 : 0.15;
  const stroke = `hsl(var(--heroui-default-400) / ${opacity})`;
  const svg = `<svg width='${GRID_SIZE}' height='${GRID_SIZE}' xmlns='http://www.w3.org/2000/svg'>
    <defs>
      <pattern id='grid' width='${GRID_SIZE}' height='${GRID_SIZE}' patternUnits='userSpaceOnUse'>
        <path d='M ${GRID_SIZE} 0 L 0 0 0 ${GRID_SIZE}' fill='none' stroke='${stroke}' stroke-width='1' stroke-dasharray='5,5'/>
      </pattern>
    </defs>
    <rect width='100%' height='100%' fill='url(#grid)'/>
  </svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
};
/**
 * 旧版固定画布高度（保留导出仅为兼容外部引用）。
 *
 * @deprecated 画布高度现在由 `containerHeight` 按卡片布局的 `max(y + h)` 动态计算，
 * 不再有固定 2000px 上限，避免大布局被截断。
 */
export const CONTAINER_HEIGHT = 2000;

interface FreeDragCardProps {
  card: CardConfig;
  roleId: string;
  isEditMode: boolean;
  onRemoveCard: (cardId: string) => void;
  onUpdatePosition: (cardId: string, x: number, y: number) => void;
}

// Individual draggable card
function FreeDragCard({
  card,
  roleId,
  isEditMode,
  onRemoveCard,
  isDragging,
  showGridCoords,
  onLongPress,
  onExitEditMode,
  highlightCardId,
  stacked = false,
}: FreeDragCardProps & {
  isDragging?: boolean;
  showGridCoords?: boolean;
  onLongPress?: () => void;
  onExitEditMode?: () => void;
  highlightCardId?: string | null;
  /**
   * 纵向堆叠模式（窄屏）。
   *
   * `true` 时卡片不再是画布上的绝对定位块，而是普通文档流里的一行：
   * 宽度撑满内容区（`width: 100%`），高度仍按 `h * cell` 换算，于是
   * 「高几格」的语义在手机上保持可读。此时拖拽自由摆放没有意义
   * （坐标是给网格用的），因此 dnd-kit 被禁用，编辑模式只剩删除。
   */
  stacked?: boolean;
}) {
  const { t } = useTranslation();
  /** 格子边长恒为 GRID_SIZE（1:1，不缩放） */
  const cell = GRID_SIZE;

  const draggable = useDraggable({
    id: card.id,
    // 堆叠模式下卡片按文档流排列，自由拖拽既无意义也会把卡片拖出画布
    disabled: !isEditMode || stacked,
  });

  const { setNodeRef, attributes, listeners, transform } = draggable;

  // Use reusable long press hook
  const {
    longPressProgress,
    handlePointerDown,
    handlePointerUp: originalHandlePointerUp,
    handlePointerLeave,
    triggerDragStart,
  } = useLongPressDrag({
    isEditMode,
    isDragging: isDragging || false,
    onLongPress,
  });

  // Create a ref to track the latest isDragging value
  const isDraggingRef = useRef(isDragging);

  // Update the ref whenever isDragging changes
  useEffect(() => {
    isDraggingRef.current = isDragging;
  }, [isDragging]);

  // Wrap handlePointerUp to check if we should exit edit mode
  const handlePointerUp = () => {
    logger.info(
      "handlePointerUp called, isEditMode: " +
        isEditMode +
        " isDragging: " +
        isDragging,
      "CardContainer",
    );

    // If in edit mode and not dragging, it means user long-pressed but didn't drag
    // In this case, we should exit edit mode
    if (isEditMode && !isDragging) {
      logger.info(
        "Pointer up in edit mode without dragging, exiting edit mode",
        "CardContainer",
      );
      // Delay slightly to allow dnd-kit to process the event
      setTimeout(() => {
        // Use the ref to get the latest value
        logger.info(
          "Checking isDraggingRef after delay: " + isDraggingRef.current,
          "CardContainer",
        );
        if (!isDraggingRef.current) {
          logger.info("Calling onExitEditMode", "CardContainer");
          onExitEditMode?.();
        }
      }, 50);
    }
    originalHandlePointerUp();
  };

  // After entering edit mode, trigger drag start if user is still holding
  useEffect(() => {
    logger.info(
      "useEffect triggered, isEditMode: " +
        isEditMode +
        " hasListeners: " +
        !!listeners?.onPointerDown,
      "CardContainer",
    );
    if (isEditMode && listeners?.onPointerDown) {
      logger.info("Calling triggerDragStart", "CardContainer");
      triggerDragStart(listeners.onPointerDown as any);
    }
  }, [isEditMode, listeners, triggerDragStart]);

  // Context menu state
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
  } | null>(null);

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({ x: e.clientX, y: e.clientY });
  };

  const getContextMenuItems = (): ContextMenuItem[] => {
    const items: ContextMenuItem[] = [];

    if (card.type === "character_list") {
      items.push({
        key: "view-list",
        label: t("card:view_list"),
        onPress: () => {
          window.dispatchEvent(
            new CustomEvent("cardAction", {
              detail: { cardId: card.id, action: "view-list" },
            }),
          );
        },
      });
      items.push({
        key: "change-role",
        label: t("card:change_role"),
        onPress: () => {
          window.dispatchEvent(
            new CustomEvent("cardAction", {
              detail: { cardId: card.id, action: "change-role" },
            }),
          );
        },
      });
    } else if (card.type === "attendance") {
      items.push({
        key: "settings",
        label: t("card:settings"),
        onPress: () => {
          window.dispatchEvent(
            new CustomEvent("cardAction", {
              detail: { cardId: card.id, action: "settings" },
            }),
          );
        },
      });
    } else if (card.type === "achievement") {
      items.push({
        key: "select-medals",
        label: t("card:ach_select_medals"),
        onPress: () => {
          window.dispatchEvent(
            new CustomEvent("cardAction", {
              detail: { cardId: card.id, action: "select-medals" },
            }),
          );
        },
      });
      items.push({
        key: "change-role",
        label: t("card:change_role"),
        onPress: () => {
          window.dispatchEvent(
            new CustomEvent("cardAction", {
              detail: { cardId: card.id, action: "change-role" },
            }),
          );
        },
      });
    } else if (
      card.type === "account_info" ||
      card.type === "account_progress" ||
      card.type === "domain_info" ||
      card.type === "spaceship"
    ) {
      items.push({
        key: "change-role",
        label: t("card:change_role"),
        onPress: () => {
          window.dispatchEvent(
            new CustomEvent("cardAction", {
              detail: { cardId: card.id, action: "change-role" },
            }),
          );
        },
      });
      if (card.type === "domain_info") {
        items.push({
          key: "view-list",
          label: t("card:domain_info_view_list"),
          onPress: () => {
            window.dispatchEvent(
              new CustomEvent("cardAction", {
                detail: { cardId: card.id, action: "view-list" },
              }),
            );
          },
        });
        items.push({
          key: "switch-domain",
          label: t("card:domain_info_switch_domain"),
          onPress: () => {
            window.dispatchEvent(
              new CustomEvent("cardAction", {
                detail: { cardId: card.id, action: "switch-domain" },
              }),
            );
          },
        });
      }
    }

    if (card.type === "system_resource") {
      items.push({
        key: "sr-settings",
        label: t("card:system_resource_settings"),
        onPress: () => {
          window.dispatchEvent(
            new CustomEvent("cardAction", {
              detail: { cardId: card.id, action: "system-resource-settings" },
            }),
          );
        },
      });
      items.push({
        key: "sr-refresh",
        label: t("card:system_resource_refresh_now"),
        onPress: () => {
          window.dispatchEvent(
            new CustomEvent("cardAction", {
              detail: { cardId: card.id, action: "refresh" },
            }),
          );
        },
      });
    }

    // Universal "刷新" menu item — let each card type handle its own data refresh.
    items.push({
      key: "refresh",
      label: t("card:refresh"),
      onPress: () => {
        window.dispatchEvent(
          new CustomEvent("cardAction", {
            detail: { cardId: card.id, action: "refresh" },
          }),
        );
      },
    });

    if (card.type === "todo") {
      const dispatch = (action: string) => {
        window.dispatchEvent(
          new CustomEvent("cardAction", {
            detail: { cardId: card.id, action },
          }),
        );
      };
      items.push({ key: "todo-edit", label: t("card:todo_edit_modal"), onPress: () => dispatch("todo-edit") });
      items.push({ key: "todo-open-page", label: t("card:todo_open_page"), onPress: () => dispatch("todo-open-page") });
      items.push({ key: "todo-rename", label: t("card:todo_rename"), onPress: () => dispatch("todo-rename") });
      items.push({ key: "todo-duplicate", label: t("card:todo_duplicate"), onPress: () => dispatch("todo-duplicate") });
      items.push({ key: "todo-sort", label: t("card:todo_sort_mode"), onPress: () => dispatch("todo-sort") });
      items.push({ key: "todo-hide-completed", label: t("card:todo_hide_completed"), onPress: () => dispatch("todo-hide-completed") });
      items.push({ key: "todo-clear-completed", label: t("card:todo_clear_completed"), onPress: () => dispatch("todo-clear-completed") });
      items.push({ key: "todo-color-icon", label: t("card:todo_color_icon"), onPress: () => dispatch("todo-color-icon") });
      items.push({
        key: "todo-delete-list",
        label: t("card:todo_delete_list"),
        danger: true,
        onPress: () => dispatch("todo-delete-list"),
      });
    }

    items.push({
      key: "delete",
      label: t("common.delete"),
      danger: true,
      onPress: () => {
        confirmDialog({
          title: t("card:confirm_delete_title"),
          body: t("card:confirm_delete_body"),
          confirmText: t("common.delete"),
          cancelText: t("common.cancel"),
          tone: "danger",
        }).then((confirmed) => {
          if (confirmed) onRemoveCard(card.id);
        });
      },
    });

    return items;
  };

  // Calculate position from grid coordinates (offset by 1px for card gap)
  const x = (card.x ?? 0) * cell + 1;
  const y = (card.y ?? 0) * cell + 1;

  // Apply transform if dragging.
  //
  // 拖拽位移来自 dnd-kit 的像素值，是**已经乘过缩放**的实际位移，
  // 不能再乘 cell —— 直接相加即可。
  //
  // 堆叠模式（窄屏）下卡片回到文档流：宽度 100%，高度仍按网格行数换算，
  // 于是「这卡高两格」在任何屏宽下读起来一样。绝对定位 / 拖拽位移一律不写，
  // 否则卡片会脱离文档流又叠回左上角。
  const style: React.CSSProperties = stacked
    ? {
        position: "relative",
        width: "100%",
        height: (card.h ?? 2) * cell - 2, // Default 3x2
        cursor: "default",
        // 纵向堆叠时高度就是内容高度：禁止 flex 收缩，否则父容器一旦
        // 有高度约束，卡片会被压扁成几条。
        flexShrink: 0,
        opacity: isDragging ? 0 : 1,
        visibility: isDragging ? "hidden" : "visible",
      }
    : {
        position: "absolute",
        left: x,
        top: y,
        width: (card.w ?? 3) * cell - 2,
        height: (card.h ?? 2) * cell - 2, // Default 3x2
        transform: transform
          ? `translate(${transform.x}px, ${transform.y}px)`
          : undefined,
        cursor: isEditMode ? "grab" : "default",
        // Hide original card when dragging to prevent ghosting
        opacity: isDragging ? 0 : 1,
        visibility: isDragging ? "hidden" : "visible",
      };

  return (
    <div
      ref={setNodeRef}
      style={style}
      data-card-id={card.id}
      className={`dashboard-card-shell group ${isEditMode && !stacked ? "active:cursor-grabbing" : "card-hover cursor-default"} ${
        card.id === highlightCardId ? "card-flash-highlight" : ""
      }`}
      {...(isEditMode && !stacked ? { ...attributes, ...listeners } : {})}
      onContextMenu={handleContextMenu}
      onPointerDown={(e) => {
        // 堆叠模式没有拖拽：长按进编辑也没意义（没有可以摆放的位置），
        // 直接不接管指针事件，把事件留给卡片内容自己的点击。
        if (stacked) return;
        // In edit mode, let dnd-kit handle everything
        if (isEditMode) {
          if (listeners?.onPointerDown) {
            listeners.onPointerDown(e);
          }
        } else {
          // Not in edit mode - handle long press to enter edit mode
          handlePointerDown(e);
        }
      }}
      onPointerUp={(e) => {
        // 堆叠模式下没有长按/拖拽状态要收尾
        if (stacked) return;

        // Always call our custom handlePointerUp first
        handlePointerUp();

        // Then let dnd-kit handle it if in edit mode
        if (isEditMode) {
          if (listeners?.onPointerUp) {
            listeners.onPointerUp(e);
          }
        }
      }}
      onPointerLeave={() => {
        if (!isEditMode && !stacked) {
          handlePointerLeave();
        }
      }}
    >
      {/* Long Press Progress Circle - Top Right Corner */}
      {!isEditMode && !isDragging && !stacked && longPressProgress > 0 && (
        <div className="absolute top-2 right-2 z-50 pointer-events-none">
          <GlassProgressCircle
            aria-label="Loading"
            value={longPressProgress}
            size="sm"
            className="w-12 h-12 text-primary"
          >
            <GlassProgressCircle.Track>
              <GlassProgressCircle.TrackCircle />
              <GlassProgressCircle.FillCircle />
            </GlassProgressCircle.Track>
          </GlassProgressCircle>
          {/* Progress percentage text */}
          <div className="absolute inset-0 flex items-center justify-center text-xs font-bold text-primary-text drop-shadow-md">
            {Math.round(longPressProgress)}%
          </div>
        </div>
      )}

      {/* Grid Coordinates Display - Show when dragging */}
      {showGridCoords && (
        <div className="lg-regular absolute -top-8 left-0 z-30 px-2 py-1 rounded-xl text-xs font-mono whitespace-nowrap">
          <span className="text-primary-text">Row: {card.y ?? 0}</span>
          <span className="mx-2 text-divider">|</span>
          <span className="text-secondary">Col: {card.x ?? 0}</span>
        </div>
      )}

      {/* Delete Button - Hide when dragging */}
      {isEditMode && !isDragging && (
        <button
          onClick={(e) => {
            e.stopPropagation();
            onRemoveCard(card.id);
          }}
          onPointerDown={(e) => {
            // 阻止指针事件传播，避免触发父元素的 onPointerUp
            e.stopPropagation();
          }}
          onPointerUp={(e) => {
            // 阻止指针事件传播，避免触发父元素的 onPointerUp
            e.stopPropagation();
          }}
          className="absolute top-2 right-2 z-20 p-1 bg-content1 rounded-full shadow-md hover:bg-danger/10 text-danger-text"
          aria-label="Delete card"
        >
          <svg
            className="w-4 h-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth="2"
              d="M6 18L18 6M6 6l12 12"
            />
          </svg>
        </button>
      )}

      {/* Card Content */}
      <div className="h-full w-full">
        {(() => {
          const cardRegistry = loadAllCards();
          const CardComponent = cardRegistry.get(card.type)?.component;

          if (!CardComponent) {
            return (
              <div className="p-6 lg-material border border-separator/90 rounded-[10px] h-full w-full">
                <p className="text-danger-text text-center">
                  Unknown card type: {card.type}
                </p>
              </div>
            );
          }

          return (
            <CardComponent
              roleId={roleId}
              cardId={card.id}
              settings={card.settings}
              isEditMode={isEditMode}
              w={card.w ?? 3}
              h={card.h ?? 2}
            />
          );
        })()}
      </div>

      {/* Context Menu */}
      {contextMenu && (
        <CardContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          items={getContextMenuItems()}
          onClose={() => setContextMenu(null)}
        />
      )}
    </div>
  );
}

interface CardContainerProps {
  roleId: string;
  tabId?: string;
  cards: CardConfig[];
  onRemoveCard: (cardId: string) => void;
  isEditMode?: boolean;
  onEnterEditMode?: () => void; // Callback for long press to enter edit mode
  onExitEditMode?: () => void; // Callback for exiting edit mode after drag
  highlightCardId?: string | null; // Card to flash after being added
}

export function CardContainer({
  roleId,
  tabId,
  cards,
  onRemoveCard,
  isEditMode = false,
  onEnterEditMode,
  onExitEditMode,
  highlightCardId,
}: CardContainerProps) {
  const { t } = useTranslation();
  const [sortedCards, setSortedCards] = useState<CardConfig[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  // 鼠标位置只用于拖拽时的自动滚动判断，放在 ref 里避免每次 mousemove 触发重渲染
  const mousePositionRef = useRef({ x: 0, y: 0 });
  const [extraHeight, setExtraHeight] = useState(0);
  const [draggedViaLongPress, setDraggedViaLongPress] = useState(false);
  const [highlightGrid, setHighlightGrid] = useState<{
    x: number;
    y: number;
    w: number;
    h: number;
  } | null>(null);
  const [hasCollision, setHasCollision] = useState(false);
  const sortedCardsRef = useRef<CardConfig[]>(sortedCards);

  // ========== 网格宽度与横向滚动 ==========
  //
  // 卡片坐标与尺寸都以 100px 的格子记（见 GRID_SIZE），布局是绝对定位、尺寸写死。
  // 布局总宽取决于用户拖出来的列数 `max(card.x + card.w)`，并不固定：
  // 每张卡 w=4、排在 x=0/4/8 时，一行就是 12 列 = 1200px，而 1200px 窗口里
  // 网格可用宽度只有约 838px。
  //
  // ⚠️ **不要为「装下」而整体缩放**（历史写法 `容器宽 / GRID_COLS*100`）：
  // 12 列布局会被压到 69%（实测 cell 69.7px、w=4 的卡只剩 277px），
  // 卡片肉眼可见地变小，与桌面端「保持版式」的意图相悖。
  // 现在**保持 1:1 原尺寸**，布局比容器宽时让网格区横向滚动：
  // 卡片不变形、右侧内容也还在（横向拖过去即可），而不是被外层
  // `overflow-x-hidden` 直接裁掉。
  //
  // ⚠️ 判据是**操作系统**（`isNarrowLayout()`，仅 Android），不是视口宽度。
  // 早先这里读 `matchMedia("(max-width: 639px)")`，于是把桌面窗口拖窄就会
  // 掉进单列堆叠：卡片变成只读长列表，拖拽编辑整套消失。
  const isNarrow = isNarrowLayout();

  /** 布局占用的列数（按最右卡片的右边缘）。空布局时给 1，避免 0 宽。 */
  const layoutCols = useMemo(() => {
    let cols = 1;
    for (const card of sortedCards) {
      cols = Math.max(cols, (card.x ?? 0) + (card.w ?? 3));
    }
    return cols;
  }, [sortedCards]);

  const observerRef = useRef<ResizeObserver | null>(null);

  // 网格面积元素的实时引用（测量/滚动用）。
  const gridElRef = useRef<HTMLDivElement | null>(null);

  // 用回调 ref 而不是 useEffect 起观察者：空列表时本组件会提前 return，
  // 网格 div 根本不存在，`useEffect(() => {...}, [])` 只会跑在没有节点的
  // 那一刻然后永远不再跑 —— 加进第一张卡时测量结果仍是初值，手机上
  // 第一张卡就会横向溢出。挂在 ref 上则节点出现/消失都会重新测量。
  const gridAreaRef = useCallback((el: HTMLDivElement | null) => {
    observerRef.current?.disconnect();
    observerRef.current = null;
    gridElRef.current = el;
    if (!el) return;

    const observer = new ResizeObserver(() => {
      // 只用于触发重渲染（宽度变化时网格自身按 w-full 自适应），
      // 不再改缩放系数 —— 格子恒为 GRID_SIZE，布局超出靠横向滚动。
    });
    observer.observe(el);
    observerRef.current = observer;
  }, []);

  useEffect(() => () => observerRef.current?.disconnect(), []);

  /** 格子边长恒为 GRID_SIZE（1:1，不缩放）；布局超出容器时靠横向滚动。 */
  const cell = GRID_SIZE;

  /** 横向滚动容器（供横向滚动条代理绑定，见下方渲染处的 `HorizontalScrollProxy`） */
  const hScrollRef = useRef<HTMLDivElement | null>(null);
  /** 供 `aria-controls` 关联，`useId` 保证同页多实例也不撞 */
  const horizontalScrollId = useId();

  useEffect(() => {
    sortedCardsRef.current = sortedCards;
  }, [sortedCards]);

  // 卡片自身请求调整尺寸（如系统资源卡片的「卡片尺寸」设置）
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent).detail as
        | { cardId?: string; w?: number; h?: number }
        | undefined;
      if (!detail?.cardId) return;
      const target = sortedCardsRef.current.find((c) => c.id === detail.cardId);
      if (!target) return;
      const w = Math.max(1, Math.min(20, Math.round(detail.w ?? target.w ?? 3)));
      const h = Math.max(1, Math.min(20, Math.round(detail.h ?? target.h ?? 2)));
      if (w === (target.w ?? 3) && h === (target.h ?? 2)) return;
      setSortedCards((prev) =>
        prev.map((c) => (c.id === detail.cardId ? { ...c, w, h } : c)),
      );
      void updateCardLayout(tabId ?? roleId, detail.cardId, {
        x: target.x ?? 0,
        y: target.y ?? 0,
        w,
        h,
      });
      window.dispatchEvent(
        new CustomEvent("cardLayoutChanged", { detail: { tabId: tabId ?? roleId } }),
      );
    };
    window.addEventListener("cardResize", handler);
    return () => window.removeEventListener("cardResize", handler);
  }, [tabId, roleId]);

  // Sort and initialize cards
  useEffect(() => {
    const sorted = [...cards].sort((a, b) => a.position - b.position);

    // Assign default positions to cards without x,y coordinates
    const cardsWithPositions = sorted.map((card, index) => {
      if (card.x === undefined || card.y === undefined) {
        // Calculate default position: 3 cards per row, each card is 2 grid units high
        const col = index % 3;
        const row = Math.floor(index / 3);
        return {
          ...card,
          x: col,
          y: row * 2, // Each row is 2 grid units high
          w: card.w ?? 3,
          h: card.h ?? 2,
        };
      }
      return card;
    });

    setSortedCards(cardsWithPositions);
  }, [cards.length]);

  // Calculate required container height based on card positions
  const containerHeight = useMemo(() => {
    if (sortedCards.length === 0) return 100;

    let maxY = 0;
    for (const card of sortedCards) {
      const cardBottom = ((card.y ?? 0) + (card.h ?? 2)) * cell;
      maxY = Math.max(maxY, cardBottom);
    }

    // Add padding and extra height during drag
    const basePadding = GRID_SIZE;
    return maxY + basePadding + extraHeight;
  }, [sortedCards, extraHeight, cell]);

  // Configure sensors
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 5,
      },
    }),
  );

  // Snap to grid helper
  //
  // 拖拽位移是像素值；除以 `cell`（当前缩放下的格子边长）再取整，
  // 得到的才是**网格坐标**。若仍除以固定的 GRID_SIZE，窄屏（缩放 < 1）下
  // 拖动一格会被算成不足一格、吸附不上去。
  const snapToGrid = useCallback(
    (value: number) => {
      return Math.round(value / cell) * cell;
    },
    [cell],
  );

  // Handle drag start
  const handleDragStart = (event: DragStartEvent) => {
    setActiveId(event.active.id as string);
    setIsDragging(true);
    logger.info("Drag started: " + event.active.id, "CardContainer");
  };

  // Track mouse position during drag (ref only, no re-render per move)
  useEffect(() => {
    if (!isDragging) return;

    const handleMouseMove = (e: MouseEvent) => {
      mousePositionRef.current = { x: e.clientX, y: e.clientY };
    };

    // Also listen to pointermove for better compatibility with dnd-kit
    const handlePointerMove = (e: PointerEvent) => {
      mousePositionRef.current = { x: e.clientX, y: e.clientY };
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("pointermove", handlePointerMove);
    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("pointermove", handlePointerMove);
    };
  }, [isDragging]);

  // Auto-scroll when dragging near bottom edge (rAF loop, stops when drag ends)
  useEffect(() => {
    if (!isDragging) return;

    let rafId = 0;
    const checkAutoScroll = () => {
      const windowHeight = window.innerHeight;
      const distanceFromBottom = windowHeight - mousePositionRef.current.y;

      // If mouse is within 150px of bottom edge
      if (distanceFromBottom < 150 && distanceFromBottom > 0) {
        // Scroll down smoothly - speed increases as you get closer to edge
        const scrollSpeed = Math.max(10, (150 - distanceFromBottom) / 3);
        window.scrollBy({ top: scrollSpeed, behavior: "auto" });
      }
      rafId = requestAnimationFrame(checkAutoScroll);
    };

    rafId = requestAnimationFrame(checkAutoScroll);
    return () => cancelAnimationFrame(rafId);
  }, [isDragging]);

  // Handle drag move - auto scroll based on dragged element position
  const handleDragMove = (event: DragMoveEvent) => {
    const windowHeight = window.innerHeight;

    // Method 1: Use the dragged card's rect if available
    let cardBottom: number | null = null;
    let cardLeft: number | null = null;

    if (event.active.rect.current.translated) {
      const rect = event.active.rect.current.translated;
      cardBottom = rect.top + rect.height;
      cardLeft = rect.left;
    }
    // Method 2: Fallback to mouse position
    else if (mousePositionRef.current.y > 0) {
      cardBottom = mousePositionRef.current.y;
      cardLeft = mousePositionRef.current.x;
    }

    if (cardBottom === null || cardLeft === null) return;

    const distanceFromBottom = windowHeight - cardBottom;

    // If card is near bottom edge, scroll down and expand
    if (distanceFromBottom < 200 && distanceFromBottom > -100) {
      const scrollSpeed = Math.max(15, (200 - distanceFromBottom) / 2);
      window.scrollBy({ top: scrollSpeed, behavior: "auto" });

      // Expand container height as we scroll
      setExtraHeight((prev) => prev + scrollSpeed);
    }

    // Calculate and highlight the target grid cell
    // Use delta to calculate the new position relative to the original position
    const card = sortedCards.find((c) => c.id === event.active.id);

    if (card && event.delta) {
      // Get the current grid position
      const currentGridX = card.x ?? 0;
      const currentGridY = card.y ?? 0;

      // Calculate the offset in grid units
      const offsetX = Math.round(event.delta.x / cell);
      const offsetY = Math.round(event.delta.y / cell);

      // Calculate the new grid position
      const newGridX = Math.max(0, currentGridX + offsetX);
      const newGridY = Math.max(0, currentGridY + offsetY);

      const cardW = card.w ?? 3;
      const cardH = card.h ?? 2;

      // Check for collision with other cards
      const collision = sortedCards.some((otherCard) => {
        if (otherCard.id === card.id) return false; // Skip self

        const otherX = otherCard.x ?? 0;
        const otherY = otherCard.y ?? 0;
        const otherW = otherCard.w ?? 3;
        const otherH = otherCard.h ?? 2;

        // Check if rectangles overlap
        return (
          newGridX < otherX + otherW &&
          newGridX + cardW > otherX &&
          newGridY < otherY + otherH &&
          newGridY + cardH > otherY
        );
      });

      setHasCollision(collision);

      logger.info(
        "Highlight update: currentGrid=(" +
          currentGridX +
          "," +
          currentGridY +
          ") delta=(" +
          event.delta.x +
          "," +
          event.delta.y +
          ") newGrid=(" +
          newGridX +
          "," +
          newGridY +
          ") collision=" +
          collision,
        "CardContainer",
      );

      setHighlightGrid({
        x: newGridX,
        y: newGridY,
        w: cardW,
        h: cardH,
      });
    }
  };

  // Handle drag end - snap to grid
  const handleDragEnd = async (event: DragEndEvent) => {
    logger.info(
      "handleDragEnd called: draggedViaLongPress=" +
        draggedViaLongPress +
        " activeId=" +
        event.active.id +
        " delta=" +
        JSON.stringify(event.delta),
      "CardContainer",
    );
    const { active, delta } = event;
    setActiveId(null);
    setIsDragging(false);
    setExtraHeight(0); // Reset extra height after drag
    setHighlightGrid(null); // Clear highlight
    setHasCollision(false); // Reset collision state
    logger.info("States cleared", "CardContainer");

    // Exit edit mode if entered via long press (even without dragging)
    if (draggedViaLongPress && onExitEditMode) {
      logger.info(
        "Exiting edit mode after long press (with or without drag)",
        "CardContainer",
      );
      onExitEditMode();
      setDraggedViaLongPress(false);
    }

    // If no delta, exit early (no position update needed)
    if (!delta) {
      logger.info("No delta, exiting early", "CardContainer");
      return;
    }

    const card = sortedCards.find((c) => c.id === active.id);
    if (!card) return;

    // Calculate new position（全部换算成当前缩放下的像素）
    const currentX = (card.x ?? 0) * cell;
    const currentY = (card.y ?? 0) * cell;

    const newX = snapToGrid(currentX + delta.x);
    const newY = snapToGrid(currentY + delta.y);

    // Convert back to grid coordinates
    const gridX = Math.max(0, Math.round(newX / cell));
    const gridY = Math.max(0, Math.round(newY / cell));

    const cardW = card.w ?? 3;
    const cardH = card.h ?? 2;

    // Check for collision with other cards
    const hasCollision = sortedCards.some((otherCard) => {
      if (otherCard.id === card.id) return false; // Skip self

      const otherX = otherCard.x ?? 0;
      const otherY = otherCard.y ?? 0;
      const otherW = otherCard.w ?? 3;
      const otherH = otherCard.h ?? 2;

      // Check if rectangles overlap
      return (
        gridX < otherX + otherW &&
        gridX + cardW > otherX &&
        gridY < otherY + otherH &&
        gridY + cardH > otherY
      );
    });

    if (hasCollision) {
      // Collision detected - card will snap back to original position (no update)
      logger.info(
        "Collision detected, reverting to original position",
        "CardContainer",
      );
      return;
    }

    // Update card position
    const updatedCards = sortedCards.map((c) =>
      c.id === card.id ? { ...c, x: gridX, y: gridY } : c,
    );

    setSortedCards(updatedCards);

    // Save to config
    const layoutTabId = tabId ?? roleId;
    await updateCardLayout(layoutTabId, card.id, {
      x: gridX,
      y: gridY,
      w: cardW,
      h: cardH,
    });
  };

  // Find active card for overlay
  const activeCard = activeId
    ? sortedCards.find((card) => card.id === activeId)
    : null;

  /**
   * 实际渲染顺序。
   *
   * 宽屏照旧用 `sortedCards`（按 `position`，位置由绝对定位决定、顺序无关）。
   * 窄屏是文档流堆叠，顺序直接决定阅读顺序，所以改按**视觉位置**排：
   * 先按 `y` 分排、同排按 `x`。这样手机上看到的先后与桌面网格完全一致，
   * 用户不会因为「`position` 是添加顺序、`x/y` 是拖拽后位置」两者错位，
   * 而发现同一批卡片在手机上换了次序。
   */
  const displayCards = useMemo(() => {
    if (!isNarrow) return sortedCards;
    return [...sortedCards].sort(
      (a, b) => (a.y ?? 0) - (b.y ?? 0) || (a.x ?? 0) - (b.x ?? 0),
    );
  }, [sortedCards, isNarrow]);

  // Debug: Log rendering state
  useEffect(() => {
    logger.info(
      "Render state: " +
        JSON.stringify({ isDragging, highlightGrid, activeId }),
      "CardContainer",
    );
  }, [isDragging, highlightGrid, activeId]);

  if (cards.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-80 text-center px-6">
        {/* 空态图标底：用主题色的极淡染色而不是 `lg-inset` 的中性灰 ——
            后者在浅色主题下是一块中灰板（见 globals.css 的 --lg-inset-alpha），
            空态整块屏幕只有它最重，第一眼像「出错了」而不是「还没有卡片」。
            淡主色既托住了加号，又和仪表盘的玻璃语言同源。 */}
        <div className="w-16 h-16 rounded-2xl bg-primary/10 ring-1 ring-primary/15 flex items-center justify-center mb-4">
          <svg
            className="w-8 h-8 text-primary-text"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={1.5}
              d="M12 4v16m8-8H4"
            />
          </svg>
        </div>
        <p className="text-lg font-medium text-foreground mb-2">
          {t("dashboard.no_cards")}
        </p>
        <p className="text-sm text-muted max-w-sm">
          {t("dashboard.no_cards_guide") ||
            "Click the + button at the bottom right to add cards and customize your dashboard"}
        </p>
      </div>
    );
  }

  return (
    <DndContext
      sensors={sensors}
      onDragStart={handleDragStart}
      onDragMove={handleDragMove}
      onDragEnd={handleDragEnd}
    >
      {/* 横向滚动容器：布局比可视宽度宽时（例如 12 列 = 1200px 但窗口只有
          838px 可用）由这里滚，而不是把卡片缩小或让外层 overflow-x-hidden 裁掉。

          **为什么要负 margin**：外层 `<main>` 有 `padding-right: 32px`（`lg:p-8`），
          滚动容器默认止步于内容盒右边缘（实测右边界 1158，而窗口 1200），
          于是窗口最右侧留下一条 42px 的空白 —— 卡片怎么滚都盖不到那里。
          用 `-mr-[42px]` 把滚动区向右拽出这段内边距（32px 内边距 + 纵向滚动条
          占的 10px）、再用等量 `pr-8` 还给内容，滚动条与卡片裁切边缘就都贴到
          窗口右缘了。

          `overflow-x-auto` 与 `overflow-y-visible` 不能共存（任一轴非 visible 时
          另一轴会算成 auto），所以纵向留 visible、横向 auto。

          **横向滚动条去哪了**：原生横条画在这个容器的**底边**上，而本容器就是
          整块网格（高约 1400px）—— 必须先把页面纵向滚到底才看得见它、才能拖。
          默认视口只露出顶部一两排卡片，观感就是「右边还有内容，可是没有任何
          横向滚动条」。所以这里用 `data-no-ovs` 关掉本容器自带的细滚动条
          （全局 `* { scrollbar-width: none }` 继续生效），横条改由
          `HorizontalScrollProxy` portal 到 `<main>` 下方那条独立槽位里 ——
          与侧边纵向细滚动条同源同款，同样独占一条边（详见该组件的注释）。

          本容器的 `overflow-y` 被算成 auto，但网格高度是按内容算的
          （`containerHeight`），纵向并不会溢出，所以关掉细滚动条不会丢失滚动条。 */}
      <div
        ref={hScrollRef}
        id={horizontalScrollId}
        className={
          isNarrow
            ? ""
            : "-mr-[42px] overflow-x-auto overflow-y-visible pt-2 pl-2 pr-8"
        }
        data-no-ovs={isNarrow ? undefined : ""}
        style={isNarrow ? undefined : { paddingBottom: 8 }}
      >
        <div
          ref={gridAreaRef}
          className="relative"
          style={{
            // 网格按布局真实列数撑开（1:1，不缩放），宽度不足时由外层滚动
            width: isNarrow ? "100%" : layoutCols * cell,
            minHeight: isNarrow ? undefined : containerHeight,
            // 堆叠模式没有网格坐标可供参照，画网格只会变成背景噪点
            backgroundImage:
              !isNarrow && (isEditMode || isDragging)
                ? generateGridSVG(isDragging)
                : "none",
            backgroundSize: `${cell}px ${cell}px`,
          }}
        >
        {/* Highlight Grid Cell - Fill the entire grid area */}
        {!isNarrow && isDragging && highlightGrid && (
          <div
            className={`absolute pointer-events-none transition-all duration-150 ease-out rounded-lg border-[3px] z-[100] ${
              hasCollision
                ? "bg-danger/30 border-danger shadow-[0_0_30px_hsl(var(--heroui-danger)/0.6),inset_0_0_40px_hsl(var(--heroui-danger)/0.2)]"
                : "bg-primary/30 border-primary shadow-[0_0_30px_hsl(var(--heroui-primary)/0.6),inset_0_0_40px_hsl(var(--heroui-primary)/0.2)]"
            }`}
            style={{
              left: highlightGrid.x * cell + 1,
              top: highlightGrid.y * cell + 1,
              width: highlightGrid.w * cell - 2,
              height: highlightGrid.h * cell - 2,
            }}
            data-testid="highlight-grid"
          >
            <div
              className={`lg-regular absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 text-sm font-bold px-3 py-2 rounded-xl whitespace-nowrap flex items-center gap-1 ${
                hasCollision ? "text-danger-text" : "text-primary-text"
              }`}
            >
              <MorphIcon icon={MapPin} size={14} />({highlightGrid.x},{" "}
              {highlightGrid.y}) {highlightGrid.w}x{highlightGrid.h}
              {hasCollision && <MorphIcon icon={TriangleAlert} size={14} />}
            </div>
          </div>
        )}
        {/* Grid Coordinate Labels */}
        {!isNarrow && (isEditMode || isDragging) && (
          <div className="absolute inset-0 pointer-events-none">
            {Array.from({ length: Math.ceil(containerHeight / cell) }).map(
              (_, rowIndex) => (
                <div
                  key={`row-${rowIndex}`}
                  className="absolute left-2 text-xs text-muted/50 font-mono"
                  style={{ top: rowIndex * cell + 4 }}
                >
                  {rowIndex}
                </div>
              ),
            )}
            {Array.from({ length: 20 }).map((_, colIndex) => (
              <div
                key={`col-${colIndex}`}
                className="absolute top-2 text-xs text-muted/50 font-mono"
                style={{ left: colIndex * cell + 4 }}
              >
                {colIndex}
              </div>
            ))}
          </div>
        )}
        {/* Container with dynamic height */}
        <div
          className={isNarrow ? "relative w-full flex flex-col" : "relative w-full"}
          style={
            isNarrow
              ? // 堆叠模式下高度由内容决定：卡片依次排开，间距用 margin 兜住，
                // 不用 minHeight（那 N 张卡会先被拉成一张 2000px 的空画布）
                { rowGap: 12 }
              : { minHeight: containerHeight }
          }
        >
          {displayCards.map((card) => (
            <FreeDragCard
              key={card.id}
              card={card}
              roleId={roleId}
              isEditMode={isEditMode}
              onRemoveCard={onRemoveCard}
              onUpdatePosition={() => {}}
              isDragging={activeId === card.id}
              showGridCoords={isDragging && activeId === card.id}
              highlightCardId={highlightCardId}
              stacked={isNarrow}
              onLongPress={() => {
                onEnterEditMode?.();
                setDraggedViaLongPress(true);
              }}
              onExitEditMode={onExitEditMode}
            />
          ))}
          </div>
        </div>
      </div>

      {/* 横向滚动条：网格容器高约 1400px，原生横条画在**它自己的底边**，必须先
          把页面纵向滚到底才看得见 —— 等于没有。所以把横条搬进布局在 `<main>`
          下方预留的那条独立槽位（`#dashboard-hscroll-slot`），与侧边纵向细滚动条
          同源同款、同样独占一条边（详见组件的注释）。
          窄屏是单列堆叠、没有横向溢出，不渲染。 */}
      {!isNarrow && (
        <HorizontalScrollProxy
          target={hScrollRef}
          targetId={horizontalScrollId}
        />
      )}

      {/* Drag Overlay — portaled to body so backdrop-filter ancestors don't break position:fixed（注释保留：该前提在新玻璃体系下依然成立） */}
      {createPortal(
        <DragOverlay dropAnimation={null}>
          {activeCard ? (
            <div
              // 拖拽幽灵同样套壳：与画布上卡片一致的底色/圆角/阴影
              className="dashboard-card-shell opacity-80 scale-105 rotate-2"
              style={{
                width: (activeCard.w ?? 3) * cell - 2,
                height: (activeCard.h ?? 2) * cell - 2,
              }}
            >
              {(() => {
                const cardRegistry = loadAllCards();
                const CardComponent = cardRegistry.get(
                  activeCard.type,
                )?.component;

                if (!CardComponent) {
                  return null;
                }

                return (
                  <CardComponent
                    roleId={roleId}
                    cardId={activeCard.id}
                    settings={activeCard.settings}
                    isEditMode={isEditMode}
                    w={activeCard.w ?? 3}
                    h={activeCard.h ?? 2}
                  />
                );
              })()}
            </div>
          ) : null}
        </DragOverlay>,
        document.body,
      )}
    </DndContext>
  );
}
