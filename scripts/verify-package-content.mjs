/**
 * 打包内容守卫：确保示例插件不会进入前端构建产物或 Tauri bundle。
 *
 * `examples/plugins/` 只作为仓库内的开发示例存在，运行时的插件目录在
 * `<app_data_dir>/plugins/`（见 `src-tauri/src/utils/paths.rs`）。示例插件若被
 * 误放进 `public/`、被 `bundle.resources` 引用或改写进 `frontendDist`，就会随
 * 安装包分发给所有用户；这里在 `pnpm build`（也是 `tauri build` 的
 * `beforeBuildCommand`）末尾做硬性拦截。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const distDir = path.join(root, "dist");
const tauriConfigPath = path.join(root, "src-tauri", "tauri.conf.json");

const FORBIDDEN_PATH_SEGMENTS = new Set(["examples", "sample-game", "native-hello"]);
const FORBIDDEN_FILE_NAMES = new Set(["plugin.json"]);

const problems = [];

function report(message) {
  problems.push(message);
}

function checkRelativePath(relativePath, source) {
  const normalized = relativePath.replace(/\\/g, "/");
  const segments = normalized.toLowerCase().split("/");
  const forbidden = segments.find((segment) => FORBIDDEN_PATH_SEGMENTS.has(segment));
  if (forbidden) {
    report(`${source}: '${normalized}' 含有禁止打包的示例插件路径段 '${forbidden}'`);
    return;
  }
  const baseName = segments[segments.length - 1] ?? "";
  if (FORBIDDEN_FILE_NAMES.has(baseName) && !normalized.startsWith("dist/__builtin/")) {
    report(`${source}: '${normalized}' 是插件清单文件，不应随安装包分发`);
  }
}

let checkedFiles = 0;

function scanDir(dir) {
  if (!fs.existsSync(dir)) return;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    const relativePath = path.relative(root, fullPath);
    if (entry.isDirectory()) {
      checkRelativePath(relativePath, "dist/");
      scanDir(fullPath);
    } else if (entry.isFile()) {
      checkedFiles += 1;
      checkRelativePath(relativePath, "dist/");
    }
  }
}

if (!fs.existsSync(distDir)) {
  // 允许在仅做类型检查等场景单独运行本脚本；真正的构建流程由 vite build 先生成 dist。
  console.warn("[verify-package-content] dist/ 不存在，跳过前端产物检查。");
} else {
  scanDir(distDir);
}

const tauriConfig = JSON.parse(fs.readFileSync(tauriConfigPath, "utf8"));

function flattenResourceEntries(value) {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(flattenResourceEntries);
  if (value && typeof value === "object") {
    return Object.entries(value).flatMap(([key, nested]) => [
      key,
      ...flattenResourceEntries(nested),
    ]);
  }
  return [];
}

for (const entry of flattenResourceEntries(tauriConfig.bundle?.resources)) {
  checkRelativePath(path.resolve(root, "src-tauri", entry), "src-tauri/tauri.conf.json bundle.resources");
}

const frontendDist = tauriConfig.build?.frontendDist;
if (typeof frontendDist === "string") {
  const resolved = path.resolve(root, "src-tauri", frontendDist);
  const relative = path.relative(root, resolved) || ".";
  checkRelativePath(relative, "src-tauri/tauri.conf.json build.frontendDist");
} else if (frontendDist !== undefined) {
  report("src-tauri/tauri.conf.json: build.frontendDist 不是目录字符串，无法确认不会打包示例插件");
}

if (problems.length > 0) {
  console.error("[verify-package-content] 打包内容检查失败：");
  for (const problem of problems) console.error(`  - ${problem}`);
  console.error(
    "示例插件仅用于仓库内开发演示，请从 dist/ 与 tauri.conf.json 的打包配置中移除它们。",
  );
  process.exit(1);
}

console.log(
  `[verify-package-content] 通过：dist/（${checkedFiles} 个文件）与 tauri.conf.json 未包含示例插件。`,
);
