/**
 * `tauri dev` 前置守卫：结束残留的本仓库 debug 实例。
 *
 * 完整模式注册了 `tauri-plugin-single-instance`（按 app identifier 命名互斥体）。
 * 如果上一次开发/手动启动的 `target/debug/endprotocol(.exe)` 仍在运行，
 * `cargo tauri dev` 拉起的新进程会被单实例插件拦截并立即退出，Tauri CLI 随即将
 * `beforeDevCommand`（Vite 开发服务器）一并终止，表现为「开发服务器直接退出」。
 * Windows 上残留进程还会锁住目标 exe，导致下一次链接失败。
 *
 * 这里只清理当前仓库 `target/debug` 下的普通主实例，不碰：
 * - 已安装的 release 版（路径不同，仅提示用户手动退出）；
 * - `--silent --launch-game` 驻守实例与 `--ep-plugin-host` 原生插件宿主
 *   （它们本就不注册单实例，杀掉反而会中断游戏会话 / 插件调用）。
 */
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const targetDir = process.env.CARGO_TARGET_DIR
  ? path.resolve(root, process.env.CARGO_TARGET_DIR)
  : path.join(root, "target");
const exeName = process.platform === "win32" ? "endprotocol.exe" : "endprotocol";
const debugExe = path.join(targetDir, "debug", exeName);

const SKIP_ARGS = [
  "--silent",
  "--ep-plugin-host",
  "--endfield-launch-helper",
  "--endfield-kill-helper",
  "--endfield-session-keeper",
];

function normalize(filePath) {
  try {
    return fs.realpathSync.native(filePath);
  } catch {
    return path.resolve(filePath);
  }
}

function samePath(a, b) {
  const [x, y] = [normalize(a), normalize(b)];
  return process.platform === "win32" ? x.toLowerCase() === y.toLowerCase() : x === y;
}

function listProcesses() {
  if (process.platform === "win32") {
    const script =
      "@(Get-CimInstance Win32_Process -Filter \"Name='endprotocol.exe'\" | " +
      "Select-Object ProcessId,ExecutablePath,CommandLine) | ConvertTo-Json -Compress";
    let out;
    try {
      out = execFileSync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", script],
        { encoding: "utf8", windowsHide: true, timeout: 15000 },
      );
    } catch {
      return [];
    }
    const trimmed = out.trim();
    if (!trimmed) return [];
    const parsed = JSON.parse(trimmed);
    const rows = Array.isArray(parsed) ? parsed : [parsed];
    return rows
      .filter((row) => row && row.ProcessId)
      .map((row) => ({
        pid: Number(row.ProcessId),
        path: String(row.ExecutablePath ?? ""),
        cmd: String(row.CommandLine ?? ""),
      }));
  }

  if (process.platform === "linux") {
    const result = [];
    let entries = [];
    try {
      entries = fs.readdirSync("/proc");
    } catch {
      return [];
    }
    for (const entry of entries) {
      if (!/^\d+$/.test(entry)) continue;
      try {
        const exe = fs.readlinkSync(`/proc/${entry}/exe`);
        if (!exe.endsWith(`/${exeName}`) && !exe.endsWith(` ${exeName}`)) continue;
        const cmd = fs
          .readFileSync(`/proc/${entry}/cmdline`, "utf8")
          .split("\0")
          .join(" ");
        result.push({ pid: Number(entry), path: exe.replace(/ \(deleted\)$/, ""), cmd });
      } catch {
        // 进程在遍历期间退出或无权限读取，忽略。
      }
    }
    return result;
  }

  return [];
}

function shouldSkip(cmd) {
  return SKIP_ARGS.some((flag) => new RegExp(`(^|\\s)${flag}(\\s|$)`).test(cmd));
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function killProcess(pid) {
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
  } else {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // 已退出。
    }
  }
}

const processes = listProcesses();
const stale = processes.filter(
  (proc) => proc.path && samePath(proc.path, debugExe) && !shouldSkip(proc.cmd),
);

for (const proc of stale) {
  console.log(
    `[tauri-before-dev] 结束残留的开发实例 PID ${proc.pid} (${proc.path})；` +
      "单实例插件会拦截新实例并导致 Vite 开发服务器被一起关闭。",
  );
  killProcess(proc.pid);
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && isAlive(proc.pid)) sleepSync(100);
  if (isAlive(proc.pid)) {
    console.warn(
      `[tauri-before-dev] PID ${proc.pid} 未能在 5 秒内退出，请手动结束该进程后重试。`,
    );
  }
}

const remaining = listProcesses().filter(
  (proc) =>
    proc.path &&
    !shouldSkip(proc.cmd) &&
    !stale.some((killed) => killed.pid === proc.pid) &&
    !samePath(proc.path, debugExe),
);

if (remaining.length > 0) {
  console.warn(
    "[tauri-before-dev] 检测到其他正在运行的 EndProtocol 实例：\n" +
      remaining.map((proc) => `  PID ${proc.pid} ${proc.path}`).join("\n") +
      "\n单实例插件会让 tauri dev 启动的新进程立即退出并连带关闭 Vite；调试前请先退出这些实例。",
  );
}
