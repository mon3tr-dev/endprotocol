"""Regenerate docs/reference/ipc_index.md.

Mirrors the PowerShell snippet in docs/README.md §5.1 exactly (same regexes),
but emits the full table with header counts and the existing prose notes.

Run from the repo root:  python scripts/gen_ipc_index.py
"""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "docs" / "reference" / "ipc_index.md"

CMD_RE = re.compile(r"#\[tauri::command\]")
FN_RE = re.compile(r"pub (?:async )?fn (\w+)")
INVOKE_RE = re.compile(r"""invoke\s*(?:<[^()]*>)?\s*\(\s*['"]([a-z_0-9]+)['"]""")

# ---- backend commands -------------------------------------------------------
backend: dict[str, str] = {}
for rs in sorted((ROOT / "src-tauri" / "src").rglob("*.rs")):
    lines = rs.read_text(encoding="utf-8", errors="replace").splitlines()
    rel = rs.relative_to(ROOT).as_posix()
    for i, line in enumerate(lines):
        if CMD_RE.search(line):
            # next 2 lines, same as -Context 0,2
            lookahead = " ".join(lines[i + 1:i + 3])
            m = FN_RE.search(lookahead)
            if m:
                backend[m.group(1)] = f"{rel}:{i + 1}"

# ---- frontend callers -------------------------------------------------------
frontend: dict[str, list[str]] = {}
for ts in sorted((ROOT / "src").rglob("*")):
    if ts.suffix not in {".ts", ".tsx"} or not ts.is_file():
        continue
    rel = ts.relative_to(ROOT).as_posix()
    text = ts.read_text(encoding="utf-8", errors="replace")
    for m in INVOKE_RE.finditer(text):
        cmd = m.group(1)
        callers = frontend.setdefault(cmd, [])
        if rel not in callers:
            callers.append(rel)

invoked = sum(1 for c in backend if c in frontend)
not_invoked = len(backend) - invoked

HEADER = f"""# IPC 命令索引（前端 invoke ↔ 后端定义）

> 由脚本扫描 `#[tauri::command]` 与前端 `invoke('...')` 自动生成。共 {len(backend)} 个后端命令，其中 {invoked} 个在前端有直接调用；{not_invoked} 个未见前端调用。行号基于当前工作区版本。
>
> 注：`browser_go_back` / `browser_go_forward` / `browser_reload` / `browser_navigate` / `browser_current_url` 经 `src/utils/browserViewService.ts` 的私有 `run(command, args)` 动态调用（`invoke(command, …)`，命令名不是字面量），脚本的字面量正则扫不到，已人工补录。
>
> 注：`get_arknights_cultivate` 目前**没有前端调用方** —— 后端数据链路先落地（含真实联网测试），前端展示待后续接入。
>
> 注：`get_arknights_player_info` / `get_arknights_attendance` / `do_arknights_attendance` 的调用方是**三元表达式**（`isArknights ? "get_arknights_attendance" : "get_attendance"`），脚本的字面量正则扫不到，已人工补录。

每个命令的参数、返回值与内部调用链见 [commands.md](backend/commands.md)；前端侧的封装函数见各 `utils_services_*.md`。

| 命令名 | 后端定义 | 前端调用方 |
| --- | --- | --- |
"""

# Manually-recorded call sites the literal regex cannot see (see header notes)
MANUAL: dict[str, list[str]] = {
    "browser_go_back": ["src/utils/browserViewService.ts"],
    "browser_go_forward": ["src/utils/browserViewService.ts"],
    "browser_reload": ["src/utils/browserViewService.ts"],
    "browser_navigate": ["src/utils/browserViewService.ts"],
    "browser_current_url": ["src/utils/browserViewService.ts"],
    "get_arknights_player_info": [
        "src/utils/arknightsDataService.ts",
        "src/utils/attendanceService.ts",
    ],
    "get_arknights_attendance": ["src/utils/attendanceService.ts"],
    "do_arknights_attendance": ["src/utils/attendanceService.ts"],
}

rows = []
for cmd in sorted(backend):
    callers = sorted(set(frontend.get(cmd, []) + MANUAL.get(cmd, [])))
    caller_cell = "<br>".join(f"[{c}](../../{c})" for c in callers) if callers else "—"
    rows.append(f"| `{cmd}` | [{backend[cmd]}](backend/commands.md) | {caller_cell} |")

OUT.write_text(HEADER + "\n".join(rows) + "\n", encoding="utf-8")
print(f"commands={len(backend)} invoked={invoked} not_invoked={not_invoked} -> {OUT}")
