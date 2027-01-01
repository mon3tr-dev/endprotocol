import { useEffect, useState } from "react";

type NowListener = (now: number) => void;

interface TickerBucket {
  timer: ReturnType<typeof setInterval> | null;
  listeners: Set<NowListener>;
}

/**
 * 同间隔的组件共用一个定时器：6 个组件各自 `setInterval(1000)` 会让
 * 主线程每秒醒来 6 次，共享后只醒一次。
 */
const buckets = new Map<number, TickerBucket>();

function subscribe(intervalMs: number, listener: NowListener): () => void {
  let bucket = buckets.get(intervalMs);
  if (!bucket) {
    bucket = { timer: null, listeners: new Set() };
    buckets.set(intervalMs, bucket);
  }
  const current = bucket;
  current.listeners.add(listener);

  if (current.timer === null) {
    current.timer = setInterval(() => {
      // 页面不可见时跳过刷新，避免后台空转
      if (
        typeof document !== "undefined" &&
        document.visibilityState === "hidden"
      ) {
        return;
      }
      const now = Date.now();
      current.listeners.forEach((l) => l(now));
    }, intervalMs);
  }

  return () => {
    current.listeners.delete(listener);
    if (current.listeners.size === 0) {
      if (current.timer !== null) clearInterval(current.timer);
      buckets.delete(intervalMs);
    }
  };
}

/**
 * 返回按 `intervalMs` 周期更新的当前时间戳（毫秒）。
 *
 * 替代各处手写的 `setInterval(() => setNow(Date.now()), 1000)` + 清理逻辑。
 */
export function useNow(intervalMs: number = 1000): number {
  const [now, setNow] = useState<number>(() => Date.now());

  useEffect(() => {
    const unsubscribe = subscribe(intervalMs, setNow);
    // 回到前台时立刻刷新一次，避免显示过期时间
    const onVisibility = () => {
      if (document.visibilityState === "visible") setNow(Date.now());
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      unsubscribe();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [intervalMs]);

  return now;
}

export default useNow;
