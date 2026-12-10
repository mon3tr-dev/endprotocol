import { useMemo } from "react";

/**
 * 把一维列表按「最矮列优先」切成 N 列，得到官方那种**错落的瀑布流**。
 *
 * # 为什么不用 CSS `columns`
 *
 * `columns-2` / `column-count` 是按**文档顺序从前往后填满一列再换下一列**：
 * 翻页追加时，新内容会把已有的列整体重排（第一列的下半部分被挤到第二列），
 * 卡片会在用户眼皮底下跳位置。而且列的视觉顺序与阅读顺序相反（第一列
 * 是前一半、第二列是后一半），键盘 Tab 顺序和视觉顺序对不上。
 *
 * 「最矮列优先」则是**增量**的：第 N+1 项只会追加到某一列的末尾，前面已排好
 * 的项位置不变 —— 翻页/点赞重渲染都不会跳。
 *
 * # 高度估算
 *
 * 分列需要知道每张卡片大概多高，但卡片还没渲染。用「封面宽高比 + 文字区固定
 * 高度」估算足够准：网格是等宽列，封面高度 = 列宽 / aspect，文字区高度对
 * 同一套样式是固定值。估算**只影响分到哪一列**，不影响卡片实际尺寸 ——
 * 估错无非是某列略长一点，错落感依旧成立。
 */

/** 卡片文字区（标题 + 作者行 + 互动行 + 内边距）的估算高度，近似 px。 */
const CARD_FOOTER_HEIGHT = 96;

/**
 * 估算用的基准列宽（px）。
 *
 * 刻意不读容器实际宽度：列宽只用于把比例换算成高度、再决定分到哪一列，
 * 所有列同宽，所以它只是 `图片高度 : 文字区高度` 的权重。用固定基准既能
 * 保证同样输入永远得到同样分列结果，也避开了 ResizeObserver → setState →
 * 整页重新分列的开销。
 */
const REFERENCE_COLUMN_WIDTH = 280;

export interface MasonryItem {
  /** 唯一键（React key） */
  key: string;
  /** 封面宽高比（`width / height`），用于估算高度 */
  aspect: number;
}

/**
 * @param items 按**阅读顺序**排列的条目（服务端返回的顺序）
 * @param columns 列数（窄屏 2 / 中屏 3 / 桌面 4）
 * @returns 列数组：`result[colIndex] = items...`，渲染时按列遍历
 */
export function useMasonryColumns<T extends MasonryItem>(
  items: T[],
  columns: number,
): T[][] {
  return useMemo(() => {
    const count = Math.max(1, Math.floor(columns) || 1);
    if (count === 1) return [items.slice()];

    const cols: T[][] = Array.from({ length: count }, () => []);
    const heights = new Array<number>(count).fill(0);

    for (const item of items) {
      // 找最矮的列；并列时取下标小的，保证同样输入永远得到同样结果
      let target = 0;
      for (let i = 1; i < count; i += 1) {
        if (heights[i] < heights[target]) target = i;
      }
      cols[target].push(item);
      const aspect = item.aspect > 0 ? item.aspect : 0.8;
      heights[target] += REFERENCE_COLUMN_WIDTH / aspect + CARD_FOOTER_HEIGHT;
    }

    return cols;
  }, [columns, items]);
}
