/**
 * 构建 `plugins/*` 子模块中的内置插件，并把产物汇总到 `public/__builtin/`：
 * - `public/__builtin/index.json`：内置插件清单索引（清单 + README）
 * - `public/__builtin/<id>/`：每个插件的 `main.js`、图标、README 等打包文件
 *
 * 插件源码不进入主仓库，仅以 git submodule 形式存放；Vite 打包时把
 * `public/__builtin/` 原样复制到 `dist/`，随安装包一同分发。
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pluginsDir = path.join(root, "plugins");
const outDir = path.join(root, "public", "__builtin");
const MODULE_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

const plugins = [];

if (fs.existsSync(pluginsDir)) {
  for (const entry of fs.readdirSync(pluginsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const pluginDir = path.join(pluginsDir, entry.name);
    const manifestPath = path.join(pluginDir, "plugin.json");
    if (!fs.existsSync(manifestPath)) continue;

    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    const id = manifest?.id;
    if (typeof id !== "string" || !MODULE_ID_PATTERN.test(id)) {
      throw new Error(`Invalid plugin id in ${manifestPath}: ${String(id)}`);
    }

    const buildScript = path.join(pluginDir, "scripts", "build.mjs");
    if (!fs.existsSync(buildScript)) {
      throw new Error(`Missing build script for plugin '${id}': ${buildScript}`);
    }
    const result = spawnSync(process.execPath, [buildScript], {
      cwd: pluginDir,
      stdio: "inherit",
      env: process.env,
    });
    if (result.status !== 0) {
      throw new Error(`Plugin '${id}' build failed with exit code ${result.status}`);
    }

    const distDir = path.join(pluginDir, "dist");
    const entryFile = typeof manifest.entry === "string" ? manifest.entry : "main.js";
    if (!fs.existsSync(path.join(distDir, entryFile))) {
      throw new Error(`Plugin '${id}' build did not produce entry '${entryFile}'`);
    }

    const targetDir = path.join(outDir, id);
    fs.cpSync(distDir, targetDir, { recursive: true });

    const readmePath = path.join(distDir, "README.md");
    const readme = fs.existsSync(readmePath) ? fs.readFileSync(readmePath, "utf8") : undefined;
    plugins.push({
      id,
      entry: entryFile,
      manifest,
      ...(readme ? { readme } : {}),
    });
  }
}

fs.writeFileSync(
  path.join(outDir, "index.json"),
  `${JSON.stringify({ plugins }, null, 2)}\n`,
);

console.log(`[build-builtin-plugins] bundled ${plugins.length} builtin plugin(s): ${plugins.map((p) => p.id).join(", ") || "none"}`);
