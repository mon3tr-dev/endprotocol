import { useCallback, useRef, useState } from "react";
import { useResumeVideoOnForeground } from "@/hooks/useResumeVideoOnForeground";

export interface GameBackgroundVideoProps {
  /** 视频地址（后端 `get_background_image` 下发的 `video_url`） */
  src: string;
}

/**
 * 同一个 `src` 上最多重建几次元素。
 *
 * 必须有上限：万一视频源本身不可播放（链接过期、CDN 拒绝），探针会一直判
 * 「管线僵死」，重建就变成每两秒闪一次的无限抖动 —— 比卡住更难受。给到 2 次
 * （即最多 3 个元素）足够覆盖真实的引擎僵死，救不回来的就此停手。
 */
const MAX_REBUILDS = 2;

/**
 * 游戏界面的全屏背景视频。
 *
 * 单独抽成组件（而不是在 `layouts/dashboard.tsx` 的 `pages.map` 里直接写 `<video>`）
 * 只为一件事：**能挂 hook**。恢复播放要拿到真实的元素引用，
 * 而 `pages.map` 是每次渲染现算的 JSX 片段，没有地方放 `useRef` / `useEffect`。
 *
 * `muted` + `playsInline` 是自动播放的前提（有声音的自动播放在任何现代浏览器里
 * 都会被拦），`loop` 让 8 秒左右的过场循环成持续背景。
 *
 * ## 为什么需要 `generation`
 *
 * 切走窗口再切回来时，最顽固的一种故障是「`paused === false`、`currentTime`
 * 在走，但画面冻在最后一帧」—— 解码/合成管线僵死。`play()` 和 `video.load()`
 * 都救不回来，**只有重建元素**能修（用户在界面上「切到图片模式再切回视频」
 * 就是干了这件事）。所以 hook 判定管线僵死后回调这里，本组件把 `key` 换掉
 * 逼 React 卸载旧节点、挂一个新 `<video>`。
 */
export function GameBackgroundVideo({ src }: GameBackgroundVideoProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  /**
   * 重建计数跟着 `src` 一起存，而不是用独立 state + effect 重置。
   *
   * 换成「当前 src 的代数」这种派生写法，换 `src` 时当次渲染就已经是第 0 代，
   * 不会先渲染一帧旧代数、再由 effect 补一次重置 —— 那会让元素白白重建两次。
   */
  const [rebuilds, setRebuilds] = useState<{ src: string; count: number }>({
    src,
    count: 0,
  });
  const generation = rebuilds.src === src ? rebuilds.count : 0;

  const requestRebuild = useCallback(() => {
    setRebuilds((prev) => {
      // 上一个视频留下的重建记录不能算到新视频头上，否则新视频一次机会都没有。
      const count = prev.src === src ? prev.count : 0;
      if (count >= MAX_REBUILDS) return prev.src === src ? prev : { src, count: 0 };
      return { src, count: count + 1 };
    });
  }, [src]);

  useResumeVideoOnForeground(videoRef, src, { requestRebuild, elementKey: generation });

  return (
    <video
      // `generation` 进 key：值一变，React 就丢掉旧元素、建一个新元素，
      // 让 Chromium 为它重新分配解码器与合成器。
      key={`${src}#${generation}`}
      ref={videoRef}
      src={src}
      autoPlay
      loop
      muted
      playsInline
      className="w-full h-full object-cover"
    />
  );
}

export default GameBackgroundVideo;
