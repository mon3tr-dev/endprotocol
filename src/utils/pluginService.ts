import { invoke } from "@tauri-apps/api/core";

import logger from "@/utils/logger";
import type {
  NativePluginStatus,
  PluginHttpRequestOptions,
  PluginHttpResponse,
  PluginManifest,
  PluginPermissionStatus,
  PluginPermissions,
} from "@/plugins/types";

/** 后端 `plugin_list` 返回的单个目录条目（映射为 camelCase）。 */
export interface ScannedPluginEntry {
  dirName: string;
  dir: string;
  manifest: PluginManifest | null;
  entryExists: boolean;
  hasReadme: boolean;
  error: string | null;
  fingerprint: string;
}

export interface PluginScanResult {
  pluginsDir: string;
  plugins: ScannedPluginEntry[];
}

interface RawScanResult {
  plugins_dir: string;
  plugins: Array<{
    dir_name: string;
    dir: string;
    manifest: PluginManifest | null;
    entry_exists: boolean;
    has_readme: boolean;
    error: string | null;
    fingerprint: string;
  }>;
}

function errorText(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

export async function listPlugins(): Promise<PluginScanResult> {
  try {
    const raw = await invoke<RawScanResult>("plugin_list");
    return {
      pluginsDir: raw.plugins_dir,
      plugins: (raw.plugins ?? []).map((entry) => ({
        dirName: entry.dir_name,
        dir: entry.dir,
        manifest: entry.manifest,
        entryExists: entry.entry_exists,
        hasReadme: Boolean(entry.has_readme),
        error: entry.error,
        fingerprint: entry.fingerprint,
      })),
    };
  } catch (error) {
    logger.warn("plugin_list failed: " + errorText(error), "PluginService");
    // 非 Tauri 环境（纯浏览器调试）返回空列表而不是抛错
    return { pluginsDir: "", plugins: [] };
  }
}

export async function getPluginSource(pluginId: string): Promise<string> {
  try {
    return await invoke<string>("plugin_get_source", { pluginId });
  } catch (error) {
    throw new Error(errorText(error));
  }
}

export async function readPluginAsset(
  pluginId: string,
  assetPath: string,
): Promise<string> {
  try {
    return await invoke<string>("plugin_read_asset", { pluginId, assetPath });
  } catch (error) {
    throw new Error(errorText(error));
  }
}

export async function getPluginReadme(pluginId: string): Promise<string | null> {
  try {
    return await invoke<string | null>("plugin_read_readme", { pluginId });
  } catch (error) {
    throw new Error(errorText(error));
  }
}

export async function installPluginFromUrl(
  pluginId: string,
  url: string,
  sha256?: string,
): Promise<PluginManifest> {
  try {
    return await invoke<PluginManifest>("plugin_install_url", {
      pluginId,
      url,
      sha256: sha256 ?? null,
    });
  } catch (error) {
    throw new Error(errorText(error));
  }
}

export async function installPluginFromFolder(
  sourcePath: string,
): Promise<PluginManifest> {
  try {
    return await invoke<PluginManifest>("plugin_install_folder", {
      sourcePath,
    });
  } catch (error) {
    throw new Error(errorText(error));
  }
}

export async function installPluginFromZip(
  zipPath: string,
): Promise<PluginManifest> {
  try {
    return await invoke<PluginManifest>("plugin_install_zip", { zipPath });
  } catch (error) {
    throw new Error(errorText(error));
  }
}

export async function uninstallPlugin(pluginId: string): Promise<void> {
  try {
    await invoke("plugin_uninstall", { pluginId });
  } catch (error) {
    throw new Error(errorText(error));
  }
}

export async function getPluginsDir(): Promise<string> {
  try {
    return await invoke<string>("plugin_dir");
  } catch (error) {
    throw new Error(errorText(error));
  }
}

export async function pickPluginFolder(): Promise<string | null> {
  try {
    return await invoke<string | null>("plugin_pick_folder");
  } catch (error) {
    throw new Error(errorText(error));
  }
}

export async function pickPluginZip(): Promise<string | null> {
  try {
    return await invoke<string | null>("plugin_pick_zip");
  } catch (error) {
    throw new Error(errorText(error));
  }
}

export async function pluginHttpRequest(
  options: PluginHttpRequestOptions,
  pluginId: string,
): Promise<PluginHttpResponse> {
  try {
    return await invoke<PluginHttpResponse>("plugin_http_request", {
      pluginId,
      request: {
        url: options.url,
        method: options.method ?? "GET",
        headers: options.headers ?? {},
        body: options.body ?? null,
        responseType: options.responseType,
        timeoutMs: options.timeoutMs,
      },
    });
  } catch (error) {
    throw new Error(errorText(error));
  }
}

/** 读取插件权限审批状态（declared / granted / effective）。 */
export async function getPluginPermissions(
  pluginId: string,
): Promise<PluginPermissionStatus> {
  try {
    return await invoke<PluginPermissionStatus>("plugin_get_permissions", { pluginId });
  } catch (error) {
    throw new Error(errorText(error));
  }
}

/** 保存用户在授权弹窗中逐项勾选的权限。 */
export async function grantPluginPermissions(
  pluginId: string,
  granted: PluginPermissions,
): Promise<PluginPermissionStatus> {
  try {
    return await invoke<PluginPermissionStatus>("plugin_grant_permissions", {
      pluginId,
      granted,
    });
  } catch (error) {
    throw new Error(errorText(error));
  }
}

/** 撤销插件全部授权并停止其原生子进程。 */
export async function revokePluginPermissions(pluginId: string): Promise<void> {
  try {
    await invoke("plugin_revoke_permissions", { pluginId });
  } catch (error) {
    throw new Error(errorText(error));
  }
}

/** 通过后端白名单调用宿主命令（非裸 invoke）。 */
export async function pluginInvoke<T = any>(
  pluginId: string,
  command: string,
  args?: Record<string, any>,
): Promise<T> {
  try {
    return await invoke<T>("plugin_invoke", { pluginId, command, args: args ?? null });
  } catch (error) {
    throw new Error(errorText(error));
  }
}

/** 更新 meta 由后端按清单声明的 HTTPS 地址抓取；内置插件尚未覆盖安装时可用传入的兜底地址。 */
export async function fetchPluginUpdateMeta(
  pluginId: string,
  updateUrl?: string,
): Promise<string> {
  try {
    return await invoke<string>("plugin_fetch_update_meta", {
      pluginId,
      updateUrl: updateUrl ?? null,
    });
  } catch (error) {
    throw new Error(errorText(error));
  }
}

export async function nativeStart(pluginId: string): Promise<NativePluginStatus> {
  try {
    return await invoke<NativePluginStatus>("plugin_native_start", { pluginId });
  } catch (error) {
    throw new Error(errorText(error));
  }
}

export async function nativeCall<T = any>(
  pluginId: string,
  method: string,
  payload?: any,
  timeoutMs?: number,
): Promise<T> {
  try {
    return await invoke<T>("plugin_native_call", {
      pluginId,
      method,
      payload: payload ?? null,
      timeoutMs: timeoutMs ?? null,
    });
  } catch (error) {
    throw new Error(errorText(error));
  }
}

export async function nativeStop(pluginId: string): Promise<void> {
  try {
    await invoke("plugin_native_stop", { pluginId });
  } catch (error) {
    throw new Error(errorText(error));
  }
}

export async function nativeStatus(pluginId: string): Promise<NativePluginStatus> {
  try {
    return await invoke<NativePluginStatus>("plugin_native_status", { pluginId });
  } catch (error) {
    throw new Error(errorText(error));
  }
}
