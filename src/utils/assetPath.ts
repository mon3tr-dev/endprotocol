/**
 * 内置 Web 资源路径判断（`public/` 打包后由 WebView 直接按 URL 加载的文件，
 * 如 `/assets/...`、`/games/...`、`/app-icon.png`）。
 *
 * 不能只看「是否以 `/` 开头」：Android（以及 Linux/macOS 桌面）后端返回的
 * 头像、缓存图片是**设备绝对路径**（例如 Android 上
 * `/data/user/0/cn.msk_network.endprotocol/image_cache/avatars/xxx.png`），
 * 同样以 `/` 开头。若误当成 Web 资源直接塞给 `<img src>`，WebView 会把它拼到
 * `http://tauri.localhost` 下请求 → 404 → 图片永远显示不出来（头像退化成首字母）。
 *
 * 这里显式排除常见的设备文件系统前缀；其余 `/...` 路径才按内置资源处理。
 */
const DEVICE_FS_PREFIXES = [
  "/data/",
  "/storage/",
  "/sdcard/",
  "/mnt/",
  "/system/",
  "/vendor/",
  "/product/",
  "/home/",
  "/Users/",
  "/private/",
  "/Volumes/",
  "/var/",
  "/tmp/",
  "/opt/",
  "/root/",
  "/etc/",
  "/proc/",
  "/run/",
  "/usr/",
  "/dev/",
];

/**
 * 是否为打包进 WebView 的内置资源。
 *
 * - `/assets/...`、`/games/...`、`/app-icon.png` → `true`（直接交给 `<img>`）
 * - `/data/user/0/...`、`/home/...` 等设备绝对路径 → `false`（需经 `read_image_file` 读盘）
 * - `http(s)://...`、`blob:`、`data:`、Windows 盘符路径 → `false`
 */
export function isBundledAssetPath(src: string | null | undefined): boolean {
  if (!src || !src.startsWith("/") || src.startsWith("//")) return false;
  if (src.includes("\\")) return false;
  return !DEVICE_FS_PREFIXES.some((prefix) => src.startsWith(prefix));
}
