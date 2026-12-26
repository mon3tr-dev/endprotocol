import { useCallback, useEffect, useRef, useState } from "react";
import clsx from "clsx";
import { useTranslation } from "react-i18next";

import { cacheManager } from "@/utils/imageCacheManager";
import { isBundledAssetPath } from "@/utils/assetPath";

/**
 * 进入「距视口多远」才开始真正下载（px）。
 *
 * 与 `utils/imageLoader.tsx` 的 `Img` 取同一个量级：留一屏多一点余量，
 * 用户滑到卡片时图基本已经就绪，不会看到一片转圈。
 */
const LOAD_ROOT_MARGIN = "400px";

/**
 * 首次渲染就能画出来的状态：内存里的 blob URL，且这张图「马上就要被看到」。
 *
 * 用 **`useState` 惰性初值**（而不是在 `useEffect` 里查）是这里的关键 —— effect
 * 在首次绘制**之后**才跑，那时占位块已经画上屏了。`currentView` 页面级切换会卸载
 * 首页，返回时虚拟窗口内的缩略图重新挂载，只有同步取值才能让回来的第一帧直接是真图；
 * 否则整屏先是一片空块，再一张张补上来，看上去像卡了一下（这正是要修的问题）。
 *
 * # 为什么必须 `isHeld` 而不是 `isCached`
 *
 * 缓存里通常躺着几十张早就滚出视口的图。放它们全上屏，解码后的位图会一直留在
 * 内存里，与「滑出 400px 就卸掉 `<img>`」的设计直接冲突。`isHeld`（被 pin 或
 * 仍被引用）只覆盖视口缓冲带内的图片 —— 正好是用户从详情返回时眼前这一屏。
 * 离开首页内容流时它们被 `holdReferenced` 按住，回来时仍是 held。
 *
 * `decoded` 在命中时直接给 `true`：那个 blob URL 的位图上一轮已经解过码，还在
 * 浏览器的解码缓存里，再让游离 `Image` 探一遍只是白等一个微任务。
 *
 * 调用方直接传进来的 `blob:`/`data:` 地址不在 `cacheManager` 里（它只管远程
 * 地址的下载缓存），`isHeld` 恒为 false，自然走原来的「进视口再加载」路径 ——
 * 这类地址不会被驱逐，也就不存在本文要解决的问题。
 *
 * `peek` 会顺手 `cancelEviction` + `touch`，两者都幂等，StrictMode 下渲染两次没问题。
 */
function isBundledAsset(src: string | undefined): src is string {
  return isBundledAssetPath(src);
}

function initialSnapshot(src: string | undefined): { url: string; decoded: boolean } {
  if (!src) return { url: "", decoded: false };
  // `public/` 下的内置资源直接由浏览器加载，无需磁盘缓存或懒加载占位。
  if (isBundledAsset(src)) return { url: src, decoded: true };
  if (!cacheManager.isHeld(src)) return { url: "", decoded: false };
  const hit = cacheManager.peek(src);
  return hit ? { url: hit, decoded: true } : { url: "", decoded: false };
}

interface RemoteThumbProps {
  /** 远程图片地址（http/https，经后端 download_image 下载到本地缓存后显示） */
  src?: string;
  /** 备用文案（占位字母 / aria-label） */
  alt: string;
  /** 尺寸与圆角等样式（同时作用于占位与图片） */
  className?: string;
  /** 占位块额外样式 */
  fallbackClassName?: string;
  /**
   * 加载中是否显示**可见文案**（默认否，只有转圈）。
   *
   * 大尺寸封面（网格卡片、详情主图）用 `true` —— 用户盯着那块空白等的时候，
   * 一个「正在加载…」比一个转圈更能说明问题。头像/图标位放不下文字，保持默认。
   */
  showLoadingText?: boolean;
}

/**
 * 远程缩略图：显示前先经 `cacheManager` 下载到本地缓存（blob URL），
 * 加载失败或地址为空时回退为「首字母占位块」。
 *
 * 为什么不用 `<Img>`：`Img` 在下载失败时永远停留在 animate-pulse 占位，
 * 看起来像一直在加载；这里通过自己持有 `cacheManager.load` 的 Promise
 * 区分「加载中 / 失败」，失败立即换成字母占位。
 *
 * # 三态而不是两态
 *
 * 之前「加载中」只是一层淡淡的 `animate-pulse` 底色 —— 首屏慢网下用户看到的
 * 就是一大片跳动的空块，分不清是还在加载还是坏了。现在加载中会显式画一个
 * **转圈 + 文案**（`loadingLabel`，默认「加载中…」）。网格卡片靠尺寸判断要不要
 * 显式文案：小图标位（< 48px）放不下文字，只转圈；封面大图放文字。
 *
 * # 加载完成的处理
 *
 * 拿到 blob URL 后不直接 `setSrc` 就完事，而是等 `img.decode()` ——否则大图
 * 会在主线程上做解码，一屏十几张同时解码就是明显的卡顿/掉帧。解码失败
 * （多半是 WebView 不支持该格式）退回首字母占位，不留裂图。
 *
 * 引用计数：**只在一张图处于「视口 400px 范围内」时持有缓存引用**，
 * 滚出缓冲带立刻交出。挂载但远在视口外的缩略图既不下载、也不持引用 ——
 * 否则未虚拟化长列表的大量实例会把整个缓存 pin 住，驱逐逻辑一个都踢不掉。
 *
 * # 懒加载 + 滚出即卸（为什么必须做）
 *
 * 首页帖子流已用 TanStack Virtual 限制挂载卡片及 `overscan=1`；发现视图等仍有
 * 未虚拟化、可持续追加的列表。本组件的可见性观察器仍需独立限制图片加载与解码，
 * 避免图片离开 400px 缓冲带后继续占用位图内存。早期首页曾一次性渲染所有列×卡片，
 * 挂载即 `load` 会把多页封面全下回来、全解码，并因引用不释放阻碍缓存驱逐。现在：
 *
 * 1. 只有进入视口 400px 内才真正下载 / 解码；
 * 2. 滑出 400px 后交出引用并把 `<img>` 换回占位块（解码位图随之释放）；
 * 3. 视口外的静止占位块不画转圈动画（否则几百个 `animate-spin` 一起烧 CPU）。
 *
 * 结果：内存随**可见范围**收敛，而不是随**已加载页数**增长。
 */
export function RemoteThumb({
  src,
  alt,
  className,
  fallbackClassName,
  showLoadingText = false,
}: RemoteThumbProps) {
  const { t } = useTranslation();
  /*
   * 挂载这一刻的状态：同步取自缓存（见 [`initialSnapshot`]）—— 命中时这一帧
   * 就是真图，不会先画一块空占位再等 effect 补上来。
   *
   * 惰性初值只算一次；之后 `src` 变化由下面的 effect 重新取基线。
   */
  const [initial] = useState(() => initialSnapshot(src));
  const [resolvedSrc, setResolvedSrc] = useState(initial.url);
  const [failed, setFailed] = useState(false);
  /**
   * 已经通过 decode 校验、可以安全显示（避免半张图先出现）。
   *
   * 缓存命中时初值就是 `true`：那个 blob URL 的位图上一轮已经解过码，还在
   * 浏览器的解码缓存里，再让游离 `Image` 探一遍只是白等一个微任务 —— 而
   * 那一等正是返回帖子流时「先空一帧」的另一半原因（见下面的 decode effect）。
   * 万一真的没解出像素，`<img>` 自己会补上，不会留裂图。
   */
  const [decoded, setDecoded] = useState(initial.decoded);
  /**
   * 是否已经「进入预热范围、开始加载」。
   *
   * 拿来区分「还没轮到我」（视口外，静止占位）和「正在加载」（视口附近，
   * 转圈）。⚠️ 不能直接用 `!showImage && src` 当加载态：未虚拟化长列表中的大量
   * 占位块会全都 `animate-spin`，即使用户不滚动也持续消耗 CPU。静止的占位块不消耗任何东西。
   */
  const [armed, setArmed] = useState(false);
  /**
   * 拿来量「这块占位在视口附近吗」的节点。
   *
   * 占位块与 `<img>` 是同一位置的两个形态，节点会随状态互换，所以
   * `attachRoot` 除了记引用，还要把新节点重新挂到观察器上（切换后几何位置
   * 完全一致，不会因此抖动）。
   */
  const rootRef = useRef<HTMLElement | null>(null);
  const observerRef = useRef<IntersectionObserver | null>(null);
  const attachRoot = useCallback((node: HTMLElement | null) => {
    const prev = rootRef.current;
    if (prev === node) return;
    rootRef.current = node;
    const observer = observerRef.current;
    if (!observer) return;
    if (prev) observer.unobserve(prev);
    if (node) observer.observe(node);
  }, []);

  useEffect(() => {
    if (isBundledAsset(src)) {
      setResolvedSrc(src);
      setFailed(false);
      setDecoded(true);
      setArmed(true);
      return;
    }
    if (!src) {
      setResolvedSrc("");
      setFailed(false);
      setDecoded(false);
      setArmed(false);
      return;
    }
    let cancelled = false;
    /** 当前是否已持有缓存引用（避免重复 request / release 打乱计数） */
    let holding = false;
    /** 这一轮可见期内是否已经发起过 load（节点互换会再触发一次回调） */
    let loaded = false;
    /** 是否在预热范围内 —— 滚出去之后在途的 `load` 结果要丢弃 */
    let visible = false;
    /*
     * 重置回「这个 src 的基线」，而不是无条件清空。
     *
     * `src` 换掉时确实要清掉上一张图；但若新 `src` 本身就在内存里（或根本没
     * 换），清空会把刚画上去的真图打回空块、等微任务再补回来 —— 白闪一下。
     * 用同一个 `initialSnapshot` 取基线，两种情况都自然成立：命中则值不变
     * （React 对相同值 bail out，不产生额外渲染），未命中则回到空。
     */
    const baseline = initialSnapshot(src);
    setResolvedSrc(baseline.url);
    setFailed(false);
    setDecoded(baseline.decoded);
    setArmed(false);

    const acquire = () => {
      if (holding) return;
      holding = true;
      cacheManager.request([src]);
    };
    const drop = () => {
      if (!holding) return;
      holding = false;
      cacheManager.release([src]);
    };

    const load = () => {
      if (loaded) return;
      loaded = true;
      setArmed(true);
      /*
       * 已经在内存里的图（滚回来复用、或同一张图列表/详情共用）直接算作
       * 已解码：同一个 blob URL 的位图还在浏览器缓存里，不必再走一遍游离
       * Image 探针。此时 `resolvedSrc` 会在同一个微任务里补上，这一帧的
       * 转圈来不及上屏，观感上是「瞬间出现」。
       */
      if (cacheManager.isCached(src)) setDecoded(true);
      cacheManager
        .load(src)
        .then((url) => {
          if (!cancelled && visible) setResolvedSrc(url);
        })
        .catch(() => {
          if (!cancelled && visible) setFailed(true);
        });
    };

    const el = rootRef.current;
    const teardown = () => {
      cancelled = true;
      visible = false;
      drop();
    };

    // IntersectionObserver 不可用（旧环境）或量不到节点：退回「挂载即加载」
    if (typeof IntersectionObserver === "undefined" || !el) {
      visible = true;
      acquire();
      load();
      return teardown;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (!entry) return;
        if (entry.isIntersecting) {
          visible = true;
          acquire();
          if (!cancelled) load();
          return;
        }
        /*
         * 滑出 400px 缓冲带 → **交出引用、卸掉 <img>**。
         *
         * 这是内存能被真正限住的关键：即使虚拟列表限制卡片数量，缓冲带外的图片
         * 也不该继续持有缓存引用或保留解码位图，否则滚动过的图片会妨碍
         * `evictOne` 驱逐（见 `imageCacheManager`），让缓存持续增长。
         *
         * 卸载 `<img>` 只发生在**视口外**，看不见闪烁；滚回来时 blob 若还在
         * 缓存里即刻复用，被淘汰了才重新下载。`loaded` 必须一起复位，否则
         * 滚回来时会因为「已经加载过」而永远不再重新 `load`。
         */
        visible = false;
        loaded = false;
        setArmed(false);
        setResolvedSrc("");
        setDecoded(false);
        drop();
      },
      { rootMargin: LOAD_ROOT_MARGIN },
    );
    observerRef.current = observer;
    observer.observe(el);

    return () => {
      observer.disconnect();
      observerRef.current = null;
      teardown();
    };
  }, [src]);

  /**
   * blob URL 就绪后先解码，再让图片真正上屏。
   *
   * ⚠️ 用**游离的 `new Image()`** 解码，不是等 `<img>` 渲染出来再 `img.decode()`：
   * 加载态下根节点是占位块、`<img>` 根本没挂载，拿它的 ref 永远是 null，
   * decode 就永远跑不到 —— 结果是「一直转圈，图永远不出来」。
   *
   * 游离 Image 解码完再把 URL 交给 React 渲染，浏览器可以直接复用已解码的
   * 位图（同一个 blob URL），上屏那一帧不会有二次解码开销。
   */
  useEffect(() => {
    if (!resolvedSrc || decoded) return;
    let cancelled = false;
    const probe = new Image();
    probe.src = resolvedSrc;
    void probe
      .decode()
      .then(() => {
        if (!cancelled) setDecoded(true);
      })
      .catch(() => {
        // 解码失败：当作加载失败，交给占位块，不留裂图
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [decoded, resolvedSrc]);

  const showImage = Boolean(resolvedSrc) && decoded && !failed;
  const isLoading = armed && Boolean(src) && !showImage && !failed;
  /**
   * 首字母只有在**确实没图**时才显示（地址为空 / 下载失败）。
   *
   * 「还没轮到加载」（视口外、`armed` 为 false）画的是纯色空块 —— 巨大封面上
   * 浮一个标题首字母既没有信息量又显得像坏图，而它马上就滚进视口、被真图替掉。
   */
  const showLetter = !src || failed;

  if (!showImage) {
    return (
      <div
        ref={attachRoot}
        aria-label={alt}
        role="img"
        aria-busy={isLoading || undefined}
        className={clsx(
          "flex flex-col items-center justify-center gap-1 overflow-hidden bg-default-200/50 text-[10px] font-semibold text-muted shrink-0",
          className,
          fallbackClassName,
        )}
      >
        {isLoading ? (
          <>
            {/*
             * 转圈：小尺寸位置（头像、图标）只显示这个。
             *
             * 用普通 `animate-spin` 而不是 GlassSpinner —— 这里每屏可能有
             * 几十个实例，玻璃组件自带阴影与多层结构，纯装饰的位置没必要。
             * 大尺寸封面（`showLoadingText`）配一个大一点的环，小头像位用小环。
             */}
            <span
              aria-hidden
              className={clsx(
                "animate-spin rounded-full border-2 border-foreground/15 border-t-foreground/50",
                showLoadingText ? "h-6 w-6" : "h-4 w-4",
              )}
            />
            {showLoadingText ? (
              <span className="text-[11px] font-medium text-muted">
                {t("media_feed_page.loading")}
              </span>
            ) : (
              <span className="sr-only">{t("media_feed_page.loading")}</span>
            )}
          </>
        ) : showLetter ? (
          alt.charAt(0) || "?"
        ) : null}
      </div>
    );
  }

  return (
    <img
      ref={attachRoot}
      src={resolvedSrc}
      alt={alt}
      // 异步解码：不阻塞主线程，滚动时不会一卡一卡
      decoding="async"
      className={clsx(className, "object-cover shrink-0")}
    />
  );
}
