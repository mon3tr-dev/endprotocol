import { useEffect, useRef, useState } from "react";
import Hls from "hls.js";

import { logError } from "@/utils/logger";
import { createHlsConfig, needsVideoProxy, toProxyUrl } from "@/utils/videoProxy";

/**
 * 网格里的**视频悬停预览**。
 *
 * # 它和 `HlsVideo` 不是一回事
 *
 * `HlsVideo` 是详情页的完整播放器：自绘控制条、进度、音量、全屏、键盘快捷键、
 * 鼠标静止淡出……那是「用户决定要看这条视频」的场景。
 *
 * 网格里用户还没决定 —— 他只是在浏览瀑布流，鼠标偶然扫过某张卡片。这时需要的是：
 * - **静音**（否则一屏十几个卡片同时出声）；
 * - **循环**（扫过的时间通常只有几秒，没必要从 0 播到底）；
 * - **无控件**（一个播放按钮出现在卡片封面上会误导读成"点了就暂停"）；
 * - **轻**：不进 DOM 就不加载，离开就销毁，绝不能把十几路 HLS 都挂着。
 *
 * # 懒加载与销毁
 *
 * `active` 为假时**完全不创建 `<video>`**。只有真正 hover（且过了防抖）才挂
 * hls.js 实例；`active` 变假立刻 `destroy()` 并摘掉 src —— 瀑布流里同时
 * 悬停两张卡片的情况几乎不存在，但快速划过去会连续触发十几张，
 * 不销毁就是十几路 HLS 同时拉分片。
 *
 * # 为什么要防抖
 *
 * 鼠标从卡片 A 划到卡片 B 会经过中间的卡片，每张都会触发一次 `mouseenter`。
 * 不防抖的话一次划动会创建并销毁七八个 hls 实例，机器直接被拖慢。
 * 这里等 `HOVER_DELAY_MS`，只有"停下来了"才真正开始加载。
 */

/** 悬停多久后才开始加载视频（ms）。 */
const HOVER_DELAY_MS = 260;

export interface HoverVideoPreviewProps {
  /** HLS 播放地址（m3u8）。空则不渲染任何东西。 */
  src?: string;
  /** 封面图（经缓存的 blob URL），视频出画面前盖在上面 */
  poster?: string;
  /** 是否正在悬停（由卡片的 hover 状态给出） */
  active: boolean;
  className?: string;
}

/**
 * 悬停预览播放器：静音、循环、无控件。
 *
 * 失败（`auth_key` 过期 / 编解码不支持）时**静默回退到封面** ——
 * 用户本来就没主动要播放，弹个错误反而是打扰。
 */
export function HoverVideoPreview({
  src,
  poster,
  active,
  className,
}: HoverVideoPreviewProps) {
  /** 防抖后的「真正要播」状态 */
  const [armed, setArmed] = useState(false);
  /** 已经出画面（用来淡出封面，避免看到黑屏那一帧） */
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  /* ---------- 防抖：hover 停稳了才加载 ---------- */
  useEffect(() => {
    if (!active) {
      setArmed(false);
      return;
    }
    const timer = setTimeout(() => setArmed(true), HOVER_DELAY_MS);
    return () => clearTimeout(timer);
  }, [active]);

  /* ---------- 挂载 HLS（只有 armed 时才做） ---------- */
  useEffect(() => {
    const video = videoRef.current;
    if (!armed || !src || !video) return;

    setReady(false);
    setFailed(false);

    const playable = needsVideoProxy(src) ? toProxyUrl(src) : src;

    /** 起播：静音 + inline，失败不报错（自动播放策略可能拦） */
    const attemptPlay = () => {
      video.muted = true;
      void video.play().catch(() => {
        /* 被自动播放策略拦下：保持封面即可，用户没主动点过播放 */
      });
    };

    // 原生支持 HLS（Safari / iOS）
    if (video.canPlayType("application/vnd.apple.mpegurl")) {
      video.src = playable;
      attemptPlay();
      return () => {
        video.removeAttribute("src");
        video.load();
      };
    }

    if (!Hls.isSupported()) {
      setFailed(true);
      return;
    }

    const hls = new Hls(createHlsConfig());
    hls.loadSource(playable);
    hls.attachMedia(video);

    hls.on(Hls.Events.MANIFEST_PARSED, attemptPlay);
    hls.on(Hls.Events.ERROR, (_event, data) => {
      if (!data.fatal) return;
      logError(
        `Hover preview HLS fatal error (${data.type}/${data.details})`,
        { url: src },
        "HoverVideoPreview",
      );
      setFailed(true);
    });

    return () => {
      hls.destroy();
      // 解除媒体源，否则销毁后 video 仍持着最后一张画面
      video.removeAttribute("src");
      video.load();
    };
  }, [armed, src]);

  /* ---------- 窗口隐藏时暂停 ---------- */
  useEffect(() => {
    if (!armed) return;
    const onVisibility = () => {
      const video = videoRef.current;
      if (!video) return;
      if (document.hidden) {
        // 后台不该继续解码视频：预览没有"回来继续看"的语义，回来重新起播即可
        video.pause();
      } else if (active) {
        void video.play().catch(() => {
          /* 自动播放策略可能拦下，保持暂停即可 */
        });
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [active, armed]);

  // 没地址 / 失败 / 还没 armed：一个像素都不渲染（封面由卡片自己铺着完整可见）
  if (!src || failed || !armed) return null;

  return (
    <video
      ref={videoRef}
      className={[
        "pointer-events-none absolute inset-0 h-full w-full object-cover",
        /*
         * ⚠️ 封面（用户刚看到的那张图）由卡片自己铺在下层，这里**只在真的
         * 出画面之后**才淡入。反过来做（hover 就把封面淡掉）会在防抖那
         * 260ms + 起播缓冲期间露出一块底色 —— 那正是「鼠标一放上去卡片
         * 先白了」的观感来源。
         *
         * 淡入同样是必须的：`<video>` 在首帧解码前是透明的，直接不设过渡
         * 会在封面与画面之间闪一下。
         */
        ready ? "opacity-100" : "opacity-0",
        "[transition:opacity_var(--lg-dur-base)_var(--lg-ease-standard)]",
        className ?? "",
      ].join(" ")}
      /* 封面兜底：视频解码出来之前不至于是一块黑 */
      poster={poster}
      muted
      loop
      playsInline
      /* 不要用原生控件：这是预览，不是播放器 */
      controls={false}
      disablePictureInPicture
      onLoadedData={() => setReady(true)}
      onPlaying={() => setReady(true)}
      aria-hidden
    />
  );
}
