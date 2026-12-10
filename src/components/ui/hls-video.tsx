import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import Hls from "hls.js";
import { useTranslation } from "react-i18next";

import { useCachedImage } from "@/hooks/useCachedImage";
import { logError } from "@/utils/logger";
import {
  createHlsConfig,
  needsVideoProxy,
  toProxyUrl,
} from "@/utils/videoProxy";
import {
  FullscreenIcon,
  ExitFullscreenIcon,
  PauseIcon,
  PlayIcon,
  VolumeOffIcon,
  VolumeOnIcon,
} from "@/components/ui/app-icon";

/** 秒 → `m:ss` / `h:mm:ss`。未知时长返回 `0:00`。 */
function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.floor(seconds);
  const s = total % 60;
  const m = Math.floor(total / 60) % 60;
  const h = Math.floor(total / 3600);
  const mm = h > 0 ? String(m).padStart(2, "0") : String(m);
  return `${h > 0 ? `${h}:` : ""}${mm}:${String(s).padStart(2, "0")}`;
}

interface HlsVideoProps {
  /** HLS 播放地址（.m3u8）。空值或失效时回退到封面。 */
  src?: string;
  /** 封面图（加载中 / 失败 / 未播放时显示） */
  poster?: string;
  className?: string;
  /** 是否自动播放（默认否：feed 里同时出现多个视频，自动播放会一起吵） */
  autoPlay?: boolean;
  /**
   * 初始静音。
   *
   * 详情弹窗打开即播（`autoPlay`）时必须给 `true`：桌面 WebView2 虽然配了
   * `--autoplay-policy=no-user-gesture-required`，但 Android WebView 与
   * 其它引擎仍会拦「带声音的自动播放」，被拦后 `play()` 的 Promise 直接
   * reject —— 表现为「视频帖点开只有封面，一动不动」。静音起播一定成功，
   * 用户点一下音量图标即可恢复声音。
   */
  defaultMuted?: boolean;
  /**
   * 拦截「点画面」：返回 `true` 表示这次点击已被调用方消费，本组件不再
   * 切换播放/暂停。
   *
   * 详情弹窗用它实现「评论区开着时点视频 = 关闭评论区」，而不是暂停视频。
   * 只拦画面点击 —— 控制条上的按钮自己 `stopPropagation`，不受影响。
   */
  onStageClick?: () => boolean;
  /** 循环播放 */
  loop?: boolean;
  /**
   * 播放到结尾时触发（每条视频一次）。
   *
   * 「视频连播」用它自动切到下一条 —— 不传就是普通的播完停在最后一帧。
   */
  onEnded?: () => void;
}

/**
 * HLS（m3u8）播放器 —— **自带一套自定义控件**，不使用浏览器原生 `controls`。
 *
 * # 为什么不用原生 controls
 *
 * `<video controls>` 的条是各平台浏览器自己画的：WebView2（Chromium）是
 * 白色一条压在画面底部，Android WebView 又是另一套，与整个应用的玻璃语言
 * 完全不是一套；而且无法加「已缓冲进度」「加载中环」「静音」这些我们需要
 * 的状态表达。这里改成自绘控制条：
 *
 * - 顶部：无（不挡内容）
 * - 底部浮层：播放/暂停、当前时间 / 总时长、进度条（含已缓冲段）、音量、全屏
 * - 中央：大号播放按钮（暂停时）/ 加载环（开场缓冲时）
 * - 鼠标静止 2.4s 后控制条与光标一起淡出；鼠标移动 / 触摸立刻回来
 *
 * # 为什么需要 hls.js
 *
 * 森空岛的视频是 HLS：`https://skland-vod.hycdn.cn/…-hd.m3u8?auth_key=…`。
 * 桌面端 Tauri 用的是 WebView2（Chromium），**只有 Edge/Chrome 桌面版**
 * 原生支持 HLS，而 WebView2 不保证；Android WebView 更是完全不支持。
 * 所以这里统一走 hls.js，只在它不可用（Safari 原生支持）时回退到 `<video>` 直连。
 *
 * # auth_key 会过期
 *
 * m3u8 地址带 `auth_key=<expire>-<sig>`，过期后返回 403。此时 `Hls.Events.ERROR`
 * 会触发，组件把 `failed` 置真并回退到封面 —— 不重试（重试必然还是 403），
 * 用户重新打开详情页会拿到新地址（详情接口每次返回新的签名）。
 *
 * # 为啥不设 crossOrigin
 *
 * 视频经代理取，代理已经回了 `Access-Control-Allow-Origin: *`；
 * 这里不再额外要求 CDN 自己的 CORS 头（它没有）。
 */
export function HlsVideo({
  src,
  poster,
  className,
  autoPlay = false,
  defaultMuted = false,
  onStageClick,
  loop = false,
  onEnded,
}: HlsVideoProps) {
  const { t } = useTranslation();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const shellRef = useRef<HTMLDivElement | null>(null);

  const [failed, setFailed] = useState(false);
  /**
   * 当前播放器是否已经有画面（moov/mdat 到位）。
   *
   * 用它决定要不要继续盖着封面：只靠 `poster` 的话，HLS 已经在放、但
   * `poster` 还在（Chromium 在 `play()` 之前不撤 poster）就会出现
   * 「声音在走、画面是封面」的错觉。
   */
  const [ready, setReady] = useState(false);

  /** 播放 / 缓冲 / 进度 / 时长 / 音量 状态，全部由 `<video>` 事件回填 */
  const [playing, setPlaying] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [buffered, setBuffered] = useState(0);
  const [muted, setMuted] = useState(defaultMuted);
  const [volume, setVolume] = useState(1);
  const [isFullscreen, setIsFullscreen] = useState(false);

  /**
   * 把初始静音写进 DOM。
   *
   * ⚠️ 不能用 `<video muted={…}>` 的 JSX 属性：React 对 `muted` 的处理是
   * 「设置 property 而非 attribute」，首帧属性没写上去，浏览器的自动播放
   * 策略在元素插入时就已经做完判断了 —— 带声音的 `play()` 照样被拦。
   * 必须在挂载/get src 时用 ref 显式赋值。
   */
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = defaultMuted;
    setMuted(defaultMuted);
  }, [defaultMuted, src]);

  /** 控件可见性（鼠标静止后隐藏） */
  const [controlsVisible, setControlsVisible] = useState(true);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** 拖动进度条期间不跟着 timeupdate 抖 */
  const scrubbingRef = useRef(false);

  /**
   * 最新的 `onEnded` 回调。
   *
   * 播放事件监听只在挂载时注册一次（依赖 `showControls`），如果把 `onEnded`
   * 放进依赖，父级每次重渲染（滚动、点赞回写）都会整批解绑重绑监听。
   * 用 ref 转发即可拿到最新闭包，代价是零。
   */
  const onEndedRef = useRef(onEnded);
  onEndedRef.current = onEnded;

  /**
   * 封面也要走缓存再交给 `<video poster>`。
   *
   * 直接把 CDN 原始 URL 塞进 `poster` 时 WebView 不带 Referer，CDN 会拒绝，
   * 表现是「视频没起来时连封面也看不到，只有一块黑」。统一经
   * `download_image` 落盘后拿 blob URL 才是全站一致的做法。
   */
  const cachedPoster = useCachedImage(poster);

  const showControls = useCallback(() => {
    setControlsVisible(true);
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    hideTimerRef.current = setTimeout(() => {
      // 播放中才自动隐藏；暂停时留着，否则用户找不到播放按钮
      const video = videoRef.current;
      if (video && !video.paused) setControlsVisible(false);
    }, 2400);
  }, []);

  useEffect(() => {
    return () => {
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    };
  }, []);

  // ================= hls.js / 原生 播放源挂载 =================
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !src) return;

    setFailed(false);
    setReady(false);
    setPlaying(false);
    setBuffering(false);
    setCurrentTime(0);
    setDuration(0);
    setBuffered(0);

    const playable = needsVideoProxy(src) ? toProxyUrl(src) : src;

    // 原生支持 HLS（Safari / iOS）：直接给 src，不用 hls.js。
    if (video.canPlayType("application/vnd.apple.mpegurl")) {
      video.src = playable;
      return () => {
        video.removeAttribute("src");
        video.load();
      };
    }

    if (!Hls.isSupported()) {
      // 既没有原生支持、启动不了 hls.js：直接标记失败回退封面
      setFailed(true);
      return;
    }

    // 参数集中在 `utils/videoProxy.ts`：网格悬停预览用的也是这一份
    const hls = new Hls(createHlsConfig());
    hls.loadSource(playable);
    hls.attachMedia(video);

    hls.on(Hls.Events.ERROR, (_event, data) => {
      // 只有 fatal 才回退：非 fatal 的 hls.js 会自己恢复（换码率、重试分片）
      if (!data.fatal) return;
      logError(
        `HLS fatal error (${data.type}/${data.details})`,
        { url: src },
        "HlsVideo",
      );
      setFailed(true);
    });

    return () => {
      hls.destroy();
    };
  }, [src]);

  // ================= 播放器状态同步 =================
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const syncTime = () => {
      if (scrubbingRef.current) return;
      setCurrentTime(video.currentTime);
      const ranges = video.buffered;
      if (ranges.length > 0) {
        setBuffered(ranges.end(ranges.length - 1));
      }
    };
    const syncDuration = () => {
      // HLS 的 duration 在拿到清单后才可用，且可能变化（换码率）
      if (Number.isFinite(video.duration) && video.duration > 0) {
        setDuration(video.duration);
      }
    };
    const onPlay = () => {
      setPlaying(true);
      showControls();
    };
    const onPause = () => {
      setPlaying(false);
      // 暂停时把控件留住，并把光标恢复
      setControlsVisible(true);
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    };
    const onWaiting = () => setBuffering(true);
    const onCanPlay = () => setBuffering(false);
    const onVolume = () => {
      setMuted(video.muted);
      setVolume(video.volume);
    };
    const onEnded = () => {
      setPlaying(false);
      setControlsVisible(true);
      // 连播：通知父级切下一条。放在 setState 之后，让 UI 先回到「暂停」再切。
      onEndedRef.current?.();
    };

    video.addEventListener("timeupdate", syncTime);
    video.addEventListener("progress", syncTime);
    video.addEventListener("loadedmetadata", syncDuration);
    video.addEventListener("durationchange", syncDuration);
    video.addEventListener("play", onPlay);
    video.addEventListener("pause", onPause);
    video.addEventListener("waiting", onWaiting);
    video.addEventListener("playing", onCanPlay);
    video.addEventListener("canplay", onCanPlay);
    video.addEventListener("volumechange", onVolume);
    video.addEventListener("ended", onEnded);

    return () => {
      video.removeEventListener("timeupdate", syncTime);
      video.removeEventListener("progress", syncTime);
      video.removeEventListener("loadedmetadata", syncDuration);
      video.removeEventListener("durationchange", syncDuration);
      video.removeEventListener("play", onPlay);
      video.removeEventListener("pause", onPause);
      video.removeEventListener("waiting", onWaiting);
      video.removeEventListener("playing", onCanPlay);
      video.removeEventListener("canplay", onCanPlay);
      video.removeEventListener("volumechange", onVolume);
      video.removeEventListener("ended", onEnded);
    };
  }, [showControls]);

  // 全屏状态同步（Esc 退出全屏时也要更新按钮图标）
  useEffect(() => {
    const onChange = () => {
      setIsFullscreen(document.fullscreenElement === shellRef.current);
    };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  // ================= 操作 =================
  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      // 自动播放被拦（策略 / 首次交互）时不要把它当成失败
      void video.play().catch((error) => {
        logError("Failed to play video", error, "HlsVideo");
      });
    } else {
      video.pause();
    }
    showControls();
  }, [showControls]);

  /**
   * 点击画面切换播放/暂停。
   *
   * 只在**画面本身**被点到时触发（控制条上的按钮会 stopPropagation），
   * 所以点进度条、音量不会被误判成暂停。
   *
   * 同时把焦点收进播放器：键盘快捷键只在「焦点在壳内」时响应
   * （见下方 keydown 的守卫），点一下画面就该能用空格/方向键操作。
   *
   * 调用方传了 [`onStageClick`] 且返回 `true` 时，这次点击被它消费掉
   * （详情弹窗用它做「评论区开着时点视频 = 关评论区」），这里不再暂停。
   */
  const handleStageClick = useCallback(() => {
    const shell = shellRef.current;
    if (shell && !shell.contains(document.activeElement)) {
      shell.focus({ preventScroll: true });
    }
    if (onStageClick?.()) return;
    togglePlay();
  }, [onStageClick, togglePlay]);

  const handleSeek = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    const video = videoRef.current;
    const value = Number(event.target.value);
    setCurrentTime(value);
    if (video) video.currentTime = value;
  }, []);

  const handleSeekCommit = useCallback(() => {
    scrubbingRef.current = false;
    showControls();
  }, [showControls]);

  const toggleMute = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = !video.muted;
    showControls();
  }, [showControls]);

  const handleVolume = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    const video = videoRef.current;
    if (!video) return;
    const next = Number(event.target.value);
    video.volume = next;
    // 音量拖到 0 等价于静音；拖回来时自动解除静音
    video.muted = next === 0;
    showControls();
  }, [showControls]);

  const toggleFullscreen = useCallback(() => {
    const shell = shellRef.current;
    if (!shell) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    } else {
      void shell.requestFullscreen().catch((error) => {
        logError("Failed to enter fullscreen", error, "HlsVideo");
      });
    }
    showControls();
  }, [showControls]);

  /** 键盘：空格 / K 播放暂停、← → 快退快进 5 秒、M 静音、F 全屏 */
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const video = videoRef.current;
      const shell = shellRef.current;
      if (!video || !shell) return;

      /*
       * ⚠️ 只在这个播放器**自己持有焦点**时响应，不能放宽成 `document.body`。
       *
       * 大图查看器（`image-viewer.tsx`）同样在 `window` 上监听 keydown，
       * 而它是 portal 出去的全屏浮层。若这里允许「焦点在 body 也算」，
       * 查看器开着时按空格会**同时**触发「查看器没这个键位 → 无反应」
       * 和「背后播放器暂停/播放」—— 用户在查看器里按空格，背后视频却在动。
       *
       * 所以要求焦点真的落在播放器内（点过画面或控制条之后），
       * 并且全屏时只认自己的全屏元素。
       */
      if (document.fullscreenElement && document.fullscreenElement !== shell) {
        return;
      }
      const active = document.activeElement;
      if (!active || !shell.contains(active)) return;

      switch (event.key) {
        case " ":
        case "k":
        case "K":
          event.preventDefault();
          togglePlay();
          break;
        case "ArrowLeft":
          event.preventDefault();
          video.currentTime = Math.max(0, video.currentTime - 5);
          showControls();
          break;
        case "ArrowRight":
          event.preventDefault();
          video.currentTime = Math.min(video.duration || 0, video.currentTime + 5);
          showControls();
          break;
        case "m":
        case "M":
          event.preventDefault();
          toggleMute();
          break;
        case "f":
        case "F":
          event.preventDefault();
          toggleFullscreen();
          break;
        default:
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showControls, toggleFullscreen, toggleMute, togglePlay]);

  /** 进度条比例，用于画已播放 / 已缓冲两段 */
  const progress = useMemo(() => {
    if (!duration || duration <= 0) return { played: 0, buffered: 0 };
    return {
      played: Math.min(100, (currentTime / duration) * 100),
      buffered: Math.min(100, (buffered / duration) * 100),
    };
  }, [buffered, currentTime, duration]);

  if (failed || !src) {
    return poster ? (
      <CachedPoster src={poster} className={className} />
    ) : (
      <div className={className} />
    );
  }

  return (
    <div
      ref={shellRef}
      /*
       * 外层承担「舞台 + 控件浮层」。`group` 让内部控件能用 `group-hover`
       * 之类的联动；`bg-black` 保证黑边以外的区域也是黑的（视频 ratio 与
       * 容器不完全一致时不会露出白底）。
       *
       * 鼠标静止自动淡出控件与光标：见 showControls。全屏时本身也是这个壳。
       */
      className={[
        "hls-video-shell group relative isolate flex items-center justify-center bg-black",
        /*
         * ⚠️ 全屏铺满**不能**用 `fullscreen:` 变体 —— Tailwind v4 没有这个
         * 内置变体（globals.css 里只自定义了 `narrow` / `wide`），写了会被
         * 静默丢弃，全屏后舞台仍保持小尺寸、四周一圈黑。
         *
         * 真正负责全屏尺寸的是 globals.css 里的 `.hls-video-shell:fullscreen`
         * （元素的 `:fullscreen` 由 UA 推入 top layer，祖先的 `overflow-hidden`
         * 与 `max-h` 都不再生效，所以那里要求显式写 `100vw × 100vh`）。
         * 这里的 `h-full w-full` 只是兜住「进入全屏前那一帧」。
         */
        isFullscreen ? "h-full w-full" : "",
        controlsVisible ? "" : "cursor-none",
        className ?? "",
      ].join(" ")}
      onPointerMove={showControls}
      onPointerDown={showControls}
      /* 让壳可聚焦：键盘快捷键要求焦点在壳内，点画面时由 handleStageClick 聚焦 */
      tabIndex={-1}
      role="region"
      aria-label={t("media_feed_page.video_player", "视频播放器")}
      onMouseLeave={() => {
        // 指针离开时不立即隐藏：用户可能正要点控制条按钮
        if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
        hideTimerRef.current = setTimeout(() => {
          const video = videoRef.current;
          if (video && !video.paused) setControlsVisible(false);
        }, 1200);
      }}
    >
      <video
        ref={videoRef}
        /* 不传 controls：控件全部自绘（见上方注释）。 */
        className="h-full w-full bg-black object-contain"
        /* 封面用缓存后的 blob URL（见 cachedPoster 的注释）；
           播放器真正出画面后由 onLoadedData 撤掉。 */
        poster={ready ? undefined : cachedPoster.resolved || undefined}
        playsInline
        preload="metadata"
        autoPlay={autoPlay}
        loop={loop}
        onClick={handleStageClick}
        onLoadedData={() => setReady(true)}
        onPlaying={() => setReady(true)}
        onError={() => setFailed(true)}
      />

      {/* ---------- 中央层：开场加载环 / 暂停时的大播放按钮 ---------- */}
      <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
        {buffering && !failed ? (
          <div
            className="h-9 w-9 animate-spin rounded-full border-2 border-white/25 border-t-white/90"
            aria-label={t("media_feed_page.video_buffering", "加载中")}
            role="status"
          />
        ) : !playing ? (
          /*
           * 暂停态的大播放按钮。用 `pointer-events-auto` 单独放开：
           * 外层容器是 `pointer-events-none`，否则它会挡住画面上的点击手势。
           */
          <button
            type="button"
            aria-label={t("media_feed_page.video_play", "播放")}
            onClick={(event) => {
              event.stopPropagation();
              togglePlay();
            }}
            className="pointer-events-auto inline-flex h-12 w-12 items-center justify-center rounded-full bg-black/55 text-white backdrop-blur-none transition-[transform,background-color] duration-200 ease-out hover:scale-105 hover:bg-black/70 active:scale-95"
          >
            <PlayIcon size={22} />
          </button>
        ) : null}
      </div>

      {/* ---------- 底部控制条 ---------- */}
      <div
        className={[
          "absolute inset-x-0 bottom-0 z-10 select-none px-2 pb-2 pt-8",
          // 由下往上的黑色渐变，保证白字在任何画面上都读得清
          "bg-gradient-to-t from-black/80 via-black/35 to-transparent",
          "[transition:opacity_var(--lg-dur-base)_var(--lg-ease-standard),transform_var(--lg-dur-base)_var(--lg-ease-standard)]",
          controlsVisible
            ? "pointer-events-auto translate-y-0 opacity-100"
            : "pointer-events-none translate-y-2 opacity-0",
        ].join(" ")}
        onClick={(event) => event.stopPropagation()}
      >
        {/* 进度条：自绘轨道 + 已缓冲 + 已播放，外面套一层可点的原生 range */}
        <div className="group/seek relative mb-1.5 h-4 cursor-pointer">
          <div className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 overflow-hidden rounded-full bg-white/25">
            <div
              className="absolute inset-y-0 left-0 bg-white/40"
              style={{ width: `${progress.buffered}%` }}
            />
            <div
              className="absolute inset-y-0 left-0 bg-primary"
              style={{ width: `${progress.played}%` }}
            />
          </div>
          {/* 拖拽手柄：hover / 拖动时变大，给出「可以抓」的反馈 */}
          <div
            className="pointer-events-none absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary opacity-0 shadow transition-[opacity,transform] duration-150 ease-out group-hover/seek:opacity-100"
            style={{ left: `${progress.played}%` }}
          />
          <input
            type="range"
            min={0}
            max={duration || 0}
            step={0.1}
            value={Math.min(currentTime, duration || 0)}
            aria-label={t("media_feed_page.video_seek", "播放进度")}
            onChange={handleSeek}
            onPointerDown={() => {
              scrubbingRef.current = true;
              showControls();
            }}
            onPointerUp={handleSeekCommit}
            onKeyDown={() => {
              // 键盘调进度：同样暂停 timeupdate 回写，否则方向键会和
              // 正在播放的 currentTime 打架、手柄来回跳
              scrubbingRef.current = true;
            }}
            onKeyUp={handleSeekCommit}
            onBlur={handleSeekCommit}
            /* 原生 range 完全透明，只借它的交互与无障碍语义 */
            className="absolute inset-0 h-full w-full cursor-pointer appearance-none bg-transparent outline-none [&::-webkit-slider-runnable-track]:h-4 [&::-webkit-slider-runnable-track]:bg-transparent [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:w-2 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:bg-transparent [&::-moz-range-track]:h-4 [&::-moz-range-track]:bg-transparent [&::-moz-range-thumb]:h-4 [&::-moz-range-thumb]:w-2 [&::-moz-range-thumb]:border-0"
          />
        </div>

        <div className="flex items-center gap-1.5 text-white">
          <ControlButton
            label={
              playing
                ? t("media_feed_page.video_pause", "暂停")
                : t("media_feed_page.video_play", "播放")
            }
            onClick={togglePlay}
          >
            {playing ? <PauseIcon size={16} /> : <PlayIcon size={16} />}
          </ControlButton>

          {/* 时间：等宽数字，播放时不会左右抖 */}
          <span className="shrink-0 text-[11px] tabular-nums text-white/85">
            {formatTime(currentTime)}
            <span className="mx-0.5 text-white/40">/</span>
            {formatTime(duration)}
          </span>

          <div className="ml-auto flex items-center gap-1.5">
            <div className="group/vol flex items-center">
              <ControlButton
                label={
                  muted
                    ? t("media_feed_page.video_unmute", "取消静音")
                    : t("media_feed_page.video_mute", "静音")
                }
                onClick={toggleMute}
              >
                {muted || volume === 0 ? (
                  <VolumeOffIcon size={16} />
                ) : (
                  <VolumeOnIcon size={16} />
                )}
              </ControlButton>
              {/*
               * 音量条：默认收起，hover 音量按钮或条本身时展开。
               * 用宽度过渡而不是 display 切换，收起后仍在 DOM 里，
               * 键盘 / 无障碍可以继续操作。
               */}
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={muted ? 0 : volume}
                aria-label={t("media_feed_page.video_volume", "音量")}
                onChange={handleVolume}
                className={[
                  "h-1 cursor-pointer appearance-none rounded-full bg-white/30 outline-none",
                  "[transition:width_var(--lg-dur-base)_var(--lg-ease-standard),opacity_var(--lg-dur-base)]",
                  "w-0 opacity-0 group-hover/vol:w-14 group-hover/vol:opacity-100 focus-visible:w-14 focus-visible:opacity-100",
                  "[&::-webkit-slider-thumb]:h-2.5 [&::-webkit-slider-thumb]:w-2.5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white",
                  "[&::-moz-range-thumb]:h-2.5 [&::-moz-range-thumb]:w-2.5 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-white",
                ].join(" ")}
              />
            </div>

            <ControlButton
              label={
                isFullscreen
                  ? t("media_feed_page.video_exit_fullscreen", "退出全屏")
                  : t("media_feed_page.video_fullscreen", "全屏")
              }
              onClick={toggleFullscreen}
            >
              {isFullscreen ? (
                <ExitFullscreenIcon size={16} />
              ) : (
                <FullscreenIcon size={16} />
              )}
            </ControlButton>
          </div>
        </div>
      </div>
    </div>
  );
}

/** 控制条上的图标按钮（统一尺寸与 hover 反馈）。 */
function ControlButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={(event) => {
        event.stopPropagation();
        onClick();
      }}
      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-white/90 transition-colors duration-150 hover:bg-white/15 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 active:bg-white/25"
    >
      {children}
    </button>
  );
}

/** 封面图（走缓存）。失败时静默降级为同尺寸空块，不留裂图图标。 */
export function CachedPoster({
  src,
  className,
}: {
  src: string;
  className?: string;
}) {
  const cached = useCachedImage(src);
  if (!cached.resolved) {
    return <div className={className} aria-hidden />;
  }
  return (
    <img
      src={cached.resolved}
      alt=""
      className={className}
      draggable={false}
      loading="lazy"
    />
  );
}
