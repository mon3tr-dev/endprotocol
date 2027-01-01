import { invoke } from "@tauri-apps/api/core";

/** 全屏截图结果（RGBA 像素数据以 base64 编码） */
export interface ScreenCaptureResult {
  width: number;
  height: number;
  data: string;
}

/** 截取当前屏幕，供取色器使用。失败时抛出错误由调用方展示。 */
export async function captureScreen(): Promise<ScreenCaptureResult> {
  return invoke<ScreenCaptureResult>("capture_screen");
}

/** 结束取色会话（关闭后端截屏窗口/恢复状态），失败静默忽略。 */
export async function finishScreenPick(): Promise<void> {
  try {
    await invoke("finish_screen_pick");
  } catch {
    // 会话可能已结束，忽略
  }
}
