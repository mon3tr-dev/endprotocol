/**
 * 构建插件 iframe 沙箱的 guest 运行时（单文件 IIFE + CSS）。
 *
 * 沙箱 iframe 使用 `sandbox="allow-scripts"`（无 allow-same-origin，opaque origin）。
 * 生产环境下 Tauri 内置协议的 CORS 头固定为窗口 origin，opaque origin 加载外部
 * ES module chunk 会被 CORS 拒绝；因此这里把 guest 打成不依赖任何外部请求的 IIFE，
 * 由宿主以 srcdoc 内联脚本方式注入，并配合 `connect-src 'none'` 的 CSP。
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import react from "@vitejs/plugin-react";
import tsconfigPaths from "vite-tsconfig-paths";
import tailwindcss from "@tailwindcss/vite";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "public", "__sandbox");

await build({
  root,
  configFile: false,
  publicDir: false,
  logLevel: "warn",
  plugins: [react(), tsconfigPaths(), tailwindcss()],
  // 沙箱 iframe 没有 Node 环境：必须把 `process.env.NODE_ENV` 在构建期替换掉，
  // 否则 React 内部会读取 `process` 触发 `ReferenceError: process is not defined`
  //（库模式构建不会自动注入该 define），同时让 React 走生产分支、体积更小。
  define: {
    "process.env.NODE_ENV": JSON.stringify("production"),
  },
  resolve: {
    alias: { "@": path.join(root, "src") },
  },
  build: {
    outDir,
    emptyOutDir: true,
    cssCodeSplit: false,
    minify: true,
    lib: {
      entry: path.join(root, "src", "plugins", "sandbox", "entry.tsx"),
      formats: ["iife"],
      name: "EndProtocolPluginSandbox",
      fileName: () => "guest.js",
    },
    rollupOptions: {
      output: {
        assetFileNames: (asset) =>
          asset.name?.endsWith(".css") ? "guest.css" : "guest.[ext]",
      },
    },
  },
});
