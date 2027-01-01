import { invoke } from "@tauri-apps/api/core";
import logger from "./logger";

/**
 * 窗口控制服务。
 *
 * 把 `minimize_window` / `toggle_maximize_window` / `minimize_to_tray` /
 * `app_quit` / `show_main_window` 等窗口级命令集中封装，组件不再直接 `invoke`。
 * 所有函数显式返回是否成功（或 void），失败只记日志不抛异常。
 */

export async function minimizeWindow(): Promise<boolean> {
  try {
    await invoke("minimize_window");
    return true;
  } catch (error) {
    logger.warn("minimize_window failed", error, "WindowService");
    return false;
  }
}

export async function toggleMaximizeWindow(): Promise<boolean> {
  try {
    await invoke("toggle_maximize_window");
    return true;
  } catch (error) {
    logger.warn("toggle_maximize_window failed", error, "WindowService");
    return false;
  }
}

export async function minimizeToTray(): Promise<boolean> {
  try {
    await invoke("minimize_to_tray");
    return true;
  } catch (error) {
    logger.warn("minimize_to_tray failed", error, "WindowService");
    return false;
  }
}

export async function showMainWindow(): Promise<boolean> {
  try {
    await invoke("show_main_window");
    return true;
  } catch (error) {
    logger.warn("show_main_window failed", error, "WindowService");
    return false;
  }
}

/** 退出应用（无需等待结果，失败也无可挽回）。 */
export async function quitApp(): Promise<void> {
  try {
    await invoke("app_quit");
  } catch (error) {
    logger.warn("app_quit failed", error, "WindowService");
  }
}
