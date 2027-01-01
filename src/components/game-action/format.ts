import type { TFunction } from "i18next";

/** 目录占用错误（后端 `LOCKED_BY:进程名 (PID n)|…`）→ 可读正文；其余原样返回。
 *  模块级纯函数（不依赖组件状态，只接收现成的 `t`）：曾经是组件内的
 *  useCallback，被定义在 `handleConfirmSwitch` 之后，而依赖数组在**渲染期**
 *  求值，TDZ 直接崩掉整个面板（Cannot access 'formatDirLockError' before
 *  initialization）。提升到模块层后与声明顺序无关。 */
export function formatDirLockError(
  error: unknown,
  t: TFunction,
): string {
  const raw = String(error);
  if (!raw.includes("LOCKED_BY:")) return raw;
  const payload = raw.split("LOCKED_BY:")[1]?.split("\n")[0] ?? "";
  const processes = payload
    .split("|")
    .map((p) => p.trim())
    .filter(Boolean);
  if (processes.length === 0) return raw;
  return t("launcher.dir_locked_by", { processes: processes.join("\n") });
}

/** 剩余时间秒数 → `m:ss` / `h:mm:ss` */
export function formatEta(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${m}:${String(s).padStart(2, "0")}`;
}
