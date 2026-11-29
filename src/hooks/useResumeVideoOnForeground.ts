import { useEffect, type RefObject } from "react";
import { logDebug } from "@/utils/logger";

/**
 * 让背景 `<video>` 在被系统/引擎暂停后自动恢复播放。
 *
 * 为什么需要它：应用失去焦点、或被其它窗口完全遮挡一段时间后，WebView2（Chromium）
 * 会把窗口判为「后台/被遮挡」，随之暂停媒体播放与渲染。等用户切回来时，
 * **播放器不会自己接着播** —— `paused` 就一直停在 true，画面上剩一张冻结的
 * 最后一帧，看起来就像「视频卡住了」。
 *
 * 关键点：`autoPlay` 只在元素**首次**挂载时生效，它管不了「后来被暂停」这种情况
 * （属性没变，浏览器不会重新评估）。所以必须显式 `play()`。
 *
 * ## 三种故障形态，必须分级处理
 *
 * 1. **元素被暂停**（`paused === true`）：最常见，`play()` 即可。
 * 2. **元素在播但解码管线停了**（`paused === false`，`currentTime` 却在走、画面
 *    原地不动）：`play()` 会被 `paused` 守卫直接挡掉，**什么都修不了**。这是
 *    WebView2 从「遮挡/后台」恢复后渲染进程的帧提交链路没重启的典型表现。
 *    需重开管线：改 `src` 强制 load 一趟（重置 MediaElement 的内部状态机）。
 * 3. **管线彻底僵死**（重开 `src` 也没有新帧产出）：只能把元素整个换掉，
 *    让 Chromium 重新分配解码器与合成器。
 *
 * 第 3 级正是用户手动「切到图片模式再切回视频模式」能恢复的原因 —— 那一步在
 * `layouts/dashboard.tsx` 里把 `<video>` 换成了 `<div>` 背景再换回来，等于重建
 * 元素。这里把那个手工操作自动化，并且**只在探针确认真的没有新帧时才做**，
 * 避免每次切窗口都白闪一下。
 *
 * ## 帧存活探针
 *
 * 用 `requestVideoFrameCallback`（rVFC）判断「有没有新帧送到合成器」：前台时
 * 注册一次回调，若在宽限期内没有回调但元素声称仍在播放，即判定画面已停。
 * 不支持的引擎（老 WebKit 等）退化为只看 `paused`，不会误伤。
 *
 * 三条前台信号，缺一不可：
 *   - `visibilitychange` → 页面从隐藏回到可见
 *   - `focus` / `pageshow` → 窗口重新获得焦点。部分后台化只触发这俩而
 *     `visibilityState` 始终是 `visible`，光靠 visibilitychange 会漏
 *   - `<video>` 自身的 `pause` → 兜住「引擎直接暂停、但没发任何页面事件」的情形；
 *     此刻若已在**前台**就立刻拉起，在后台则留给上面两个信号
 *
 * `play()` 返回的 Promise 必须 catch：恢复瞬间可能还没拿到可播放数据
 * （`NotAllowedError` / `AbortError`），静默忽略即可 —— 下次信号会再试。
 */

/** 回前台后等多久再验证「是否真的有新帧」。太短会把恢复中的正常起播误判成卡死。 */
const FRAME_PROBE_GRACE_MS = 900;
/** 重开管线（reload）后再等多久复查。要覆盖一次本地解码起播。 */
const RELOAD_PROBE_GRACE_MS = 1200;

type RecoveryLevel = 1 | 2 | 3;

export interface ResumeVideoOptions {
  /**
   * 判定「管线僵死」后请求重建元素（level 3）。
   *
   * 只由组件提供 —— 重建意味着换掉 DOM 节点，hook 自己做不到。缺省时降级为
   * 再 reload 一次，不会崩，只是可能修不好最顽固的那种。
   */
  requestRebuild?: () => void;
  /**
   * 元素代数。组件每次重建 `<video>` 就 +1。
   *
   * 必须有：`videoRef` 是 `useRef` 返回的稳定对象，重建元素时它**不会变**，
   * 只看它的 effect 不会重跑，监听器会继续挂在已被丢弃的旧节点上 —— 表现为
   * 「重建一次之后就再也不恢复」。把它放进依赖里，重建即重新绑定。
   */
  elementKey?: number;
}

export function useResumeVideoOnForeground(
  videoRef: RefObject<HTMLVideoElement | null>,
  /** 视频地址；变化时重新绑定（换游戏会换 src） */
  src?: string | null,
  options?: ResumeVideoOptions,
): void {
  const requestRebuild = options?.requestRebuild;
  const elementKey = options?.elementKey ?? 0;

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    let disposed = false;
    let probeTimer: number | null = null;
    let frameCallbackId: number | null = null;
    /** 已经用掉的恢复等级：只升不降，避免反复 reload 抖动。 */
    let appliedLevel: RecoveryLevel = 1;
    /** 本次 reload 是不是自己发起的（用来忽略随之而来的 pause 事件）。 */
    let selfReload = false;
    let selfReloadTimer: number | null = null;

    const clearProbe = () => {
      if (probeTimer !== null) {
        window.clearTimeout(probeTimer);
        probeTimer = null;
      }
      if (frameCallbackId !== null) {
        if (typeof video.cancelVideoFrameCallback === "function") {
          video.cancelVideoFrameCallback(frameCallbackId);
        }
        frameCallbackId = null;
      }
    };
    /** 重开媒体管线：重设 `src` 并 `load()`，重置 MediaElement 的内部状态机。 */
    const reloadPipeline = () => {
      const target = src || video.currentSrc || video.src;
      if (!target) return;
      try {
        selfReload = true;
        // 即便地址没变，重设 `src` 属性也会重新走一遍资源选择算法；随后的
        // `load()` 保证解码器与合成器这条链路整个重来。
        video.src = target;
        video.load();
        void video.play().catch(() => {});
        // 兜底：`load()` 不一定同步发 `pause`（元素本来就没在暂停态时不会发），
        // 若只在 `pause` 处理里清标志，它会一直挂着，把**下一次真实的反向暂停**
        // 当成自己发起的而忽略掉。用定时器保证标志一定会过期。
        if (selfReloadTimer !== null) window.clearTimeout(selfReloadTimer);
        selfReloadTimer = window.setTimeout(() => {
          selfReloadTimer = null;
          selfReload = false;
        }, 1000);
      } catch {
        // 保持静默：下一次前台信号会重试
      }
    };

    /**
     * 前台时验证帧存活，必要时逐级升级恢复手段。
     *
     * 只在「元素声称在播」时才怀疑：`paused === true` 属于形态 1，由 `resume`
     * 处理，这里不插手（否则会把用户主动暂停误判成卡死）。
     *
     * `attempt` 是**探针自身的代数**：每次重新探测就 +1，上一轮排定的定时器
     * 醒来后发现代数对不上就直接退出，避免旧的定时器在新一轮里反复触发降级。
     */
    let probeAttempt = 0;

    const probeFrames = (round: 1 | 2) => {
      clearProbe();
      if (typeof video.requestVideoFrameCallback !== "function") return;

      const attempt = ++probeAttempt;
      let sawFrame = false;
      frameCallbackId = video.requestVideoFrameCallback(() => {
        sawFrame = true;
        frameCallbackId = null;
      });

      probeTimer = window.setTimeout(
        () => {
          probeTimer = null;
          if (disposed || attempt !== probeAttempt) return;
          // 后台了就别管：等下次回前台再验，避免在后台白折腾重开管线。
          if (document.visibilityState === "hidden") return;
          // 同上：没有焦点说明用户根本不在看（被全屏应用盖住时 `visibilityState`
          // 仍可能是 visible，但窗口不接收帧提交），此刻重开管线只会把播放进度
          // 白白拉回开头。等 `focus` 事件来了再判。
          if (!document.hasFocus()) return;
          if (sawFrame) return;
          if (video.paused) return;
          if (video.readyState < 2) return; // 还没数据，交给后续的前台信号

          // 到这里 = 元素在播、有数据，却没新帧送合成器 → 管线停摆。
          if (round === 1) {
            appliedLevel = 2;
            logDebug(
              "[video] playing but no new frames, reloading pipeline",
              undefined,
              "video",
            );
            reloadPipeline();
            probeFrames(2);
            return;
          }

          if (requestRebuild && appliedLevel < 3) {
            appliedLevel = 3;
            logDebug(
              "[video] pipeline still stalled, rebuilding element",
              undefined,
              "video",
            );
            requestRebuild();
            return;
          }

          // 没有重建入口，或重建后仍不行：再重开一次管线，好过彻底不动。
          reloadPipeline();
        },
        round === 1 ? FRAME_PROBE_GRACE_MS : RELOAD_PROBE_GRACE_MS,
      );
    };

    const resume = () => {
      if (disposed) return;
      if (document.visibilityState === "hidden") return;

      if (video.paused) {
        void video.play().then(
          () => probeFrames(1),
          // play() 被拒时也跟进：元素可能被引擎判为「已暂停」，但管线同样需要验证。
          () => probeFrames(1),
        );
        return;
      }
      // paused === false：play() 无事可做，只能靠探针确认画面是否还活着。
      probeFrames(1);
    };

    const onVisibility = () => {
      if (document.visibilityState === "visible") resume();
      else clearProbe();
    };
    const onForeground = () => resume();
    // 引擎暂停媒体不一定伴随页面事件：暂停发生时若已在可见状态，说明不是
    // 「用户切走了」，立刻拉回来；否则等前面两个前台信号。
    const onPause = () => {
      // reloadPipeline 自己会触发 pause/emptied，别把它当成「又被暂停了」反复拉扯。
      if (selfReload) {
        selfReload = false;
        if (selfReloadTimer !== null) {
          window.clearTimeout(selfReloadTimer);
          selfReloadTimer = null;
        }
        return;
      }
      if (document.visibilityState === "visible") resume();
    };

    video.addEventListener("pause", onPause);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onForeground);
    window.addEventListener("pageshow", onForeground);

    // 挂载时若已经处于暂停（例如窗口在后台完成加载），尝试一次
    resume();

    return () => {
      disposed = true;
      clearProbe();
      if (selfReloadTimer !== null) {
        window.clearTimeout(selfReloadTimer);
        selfReloadTimer = null;
      }
      video.removeEventListener("pause", onPause);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onForeground);
      window.removeEventListener("pageshow", onForeground);
    };
  }, [videoRef, src, requestRebuild, elementKey]);
}
