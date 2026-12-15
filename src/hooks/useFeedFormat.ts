import { useCallback } from "react";
import { useTranslation } from "react-i18next";

import { toCount, toMillis } from "@/types/feed";

/**
 * Feed 展示用格式化 Hook（相对时间 / 数字缩写）。
 *
 * # 为什么抽到 hooks/
 *
 * 网格卡片（`components/feed/feed-card.tsx`）与详情弹窗
 * （`components/feed/feed-detail-modal.tsx`）都要显示「3 小时前」「1.9万」。
 * 早期这两个函数写在 `pages/media-feed.tsx` 里，拆文件后卡片就不能再引用
 * 页面内部的定义 —— 复制一份会出现两套格式化规则，两边数字迟早不一致。
 *
 * 依赖 `i18n.language` 而不是硬编码「万」：英文环境走 `k`。
 */

/**
 * 相对时间（与 App 语言无关，用 i18n 文案拼）。
 *
 * 参数放宽到 `string | number`：服务端的时间戳**同一个接口里也可能混用** ——
 * 例如活动中心 `notification.createdAtTs` 是数字，而
 * `activityStartAtTs` / `activityEndAtTs` 是字符串。让调用方每次都先包一层
 * `toMillis` 太容易漏，统一在这里用 `toMillis` 归一。
 */
export function useRelativeTime() {
  const { t } = useTranslation();
  return useCallback(
    (ts: string | number | null | undefined) => {
      const ms = toMillis(ts);
      if (!ms) return "";
      const diff = Date.now() - ms;
      if (diff < 0) return t("media_feed_page.time_just_now");
      const minutes = Math.floor(diff / 60_000);
      if (minutes < 1) return t("media_feed_page.time_just_now");
      if (minutes < 60)
        return t("media_feed_page.time_minutes_ago", { count: minutes });
      const hours = Math.floor(minutes / 60);
      if (hours < 24)
        return t("media_feed_page.time_hours_ago", { count: hours });
      const days = Math.floor(hours / 24);
      if (days < 30)
        return t("media_feed_page.time_days_ago", { count: days });
      return new Date(ms).toLocaleDateString();
    },
    [t],
  );
}

/** 数字缩写：19248 → 1.9万（跟随语言） */
export function useCompactCount() {
  const { i18n } = useTranslation();
  return useCallback(
    (value: string | number) => {
      const n = toCount(value);
      if (n < 10_000) return String(n);
      const zh = i18n.language.startsWith("zh");
      if (zh) {
        const w = n / 10_000;
        return `${w >= 10 ? Math.round(w) : w.toFixed(1).replace(/\.0$/, "")}万`;
      }
      const k = n / 1000;
      return `${k >= 10 ? Math.round(k) : k.toFixed(1).replace(/\.0$/, "")}k`;
    },
    [i18n.language],
  );
}
