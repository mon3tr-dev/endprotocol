import type { ReactNode } from "react";

export function RoleGroup({
  title,
  count,
  emptyLabel,
  badge,
  children,
}: {
  title: string;
  count: number;
  emptyLabel: string;
  /** 标题右侧的游戏标识（按游戏分组时使用） */
  badge?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="min-w-0 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <h3 className="text-xs font-semibold uppercase text-muted">{title}</h3>
          {badge}
        </div>
        <span className="text-xs tabular-nums text-muted">{count}</span>
      </div>
      {count === 0 ? (
        <p className="rounded-lg border border-dashed border-separator/70 px-3 py-5 text-center text-xs text-muted">
          {emptyLabel}
        </p>
      ) : (
        <div className="space-y-2">{children}</div>
      )}
    </section>
  );
}
