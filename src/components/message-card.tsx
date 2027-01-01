import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { cn } from "@/lib/cn";
import type { AppMessage } from "@/utils/messageStore";
import { removeMessage, markRead, resolveMessageAction } from "@/utils/messageStore";
import { PluginReadme } from "@/components/plugin-readme";

type VisualType = "info" | "warn" | "urgent";

const TYPE_STYLES: Record<VisualType, { icon: string; card: string; cardRead: string }> = {
  info: {
    icon: "bg-info/15 text-info-text",
    card: "border-info/15 bg-info/5",
    cardRead: "border-info/10 bg-info/[0.02]",
  },
  warn: {
    icon: "bg-warning/15 text-warning-text",
    card: "border-warning/15 bg-warning/5",
    cardRead: "border-warning/10 bg-warning/[0.02]",
  },
  urgent: {
    icon: "bg-danger/15 text-danger-text",
    card: "border-danger/15 bg-danger/5",
    cardRead: "border-danger/10 bg-danger/[0.02]",
  },
};

function resolveType(raw: string): VisualType {
  if (raw === "warn" || raw === "error") return "warn";
  if (raw === "urgent") return "urgent";
  return "info";
}

function TypeIcon({ type }: { type: string }) {
  const v = resolveType(type);
  const s = TYPE_STYLES[v];
  return (
    <span className={cn("flex h-7 w-7 shrink-0 items-center justify-center rounded-lg", s.icon)}>
      {v === "info" && (
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <circle cx="7" cy="7" r="5.5" />
          <path d="M7 6v4M7 4.5h.01" />
        </svg>
      )}
      {v === "warn" && (
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M7 4v3.5M7 9.5h.01" />
          <path d="M1.5 12h11L7.5 2.5 1.5 12z" />
        </svg>
      )}
      {v === "urgent" && (
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M6.5 3.5l.5-.5 1-.5" />
          <path d="M7 4v4" />
          <path d="M7 10h.01" />
          <path d="M1 12.5h12L7.5 1.5 1 12.5z" fill="currentColor" fillOpacity="0.15" />
          <path d="M1 12.5h12L7.5 1.5 1 12.5z" />
        </svg>
      )}
    </span>
  );
}

function timeAgo(ts: number, t: TFunction): string {
  const diff = Date.now() - ts;
  const sec = Math.floor(diff / 1000);
  if (sec < 60) return t("messages.just_now");
  const min = Math.floor(sec / 60);
  if (min < 60) return t("messages.minutes_ago", { count: min });
  const hr = Math.floor(min / 60);
  if (hr < 24) return t("messages.hours_ago", { count: hr });
  const d = Math.floor(hr / 24);
  return t("messages.days_ago", { count: d });
}

export function MessageCard({
  msg,
  compact = false,
  onOpen,
}: {
  msg: AppMessage;
  compact?: boolean;
  onOpen?: () => void;
}) {
  const { t } = useTranslation();
  const v = resolveType(msg.type);
  const s = TYPE_STYLES[v];
  const [loadingAction, setLoadingAction] = useState<string | null>(null);
  const [bodyExpanded, setBodyExpanded] = useState(!compact);

  /**
   * 先解析再渲染：解析不到处理函数（既没有内联 `onClick`、注册表里也没这个
   * `actionId`）的动作用于**不可点击的旧存量消息**，直接不渲染。
   *
   * 早先这里无条件渲染 `msg.actions`，于是会话恢复后从 `sessionStorage` 读回的
   * 更新通知会显示一个"立即更新"按钮 —— 函数已经被 `JSON.stringify` 丢弃，
   * 点下去只走了 `Promise.resolve(undefined)`，看起来就是按钮完全没反应。
   */
  const actions = (msg.actions ?? [])
    .map((action) => ({ action, handler: resolveMessageAction(action) }))
    .filter(
      (entry): entry is typeof entry & { handler: () => void | Promise<void> } =>
        entry.handler !== null,
    );

  return (
    <div
      className={cn(
        "group flex gap-3 p-3 rounded-xl transition-all duration-200",
        actions.length > 0 ? "cursor-default" : "cursor-pointer",
        compact
          ? "border-0 bg-transparent"
          : cn("border", msg.read ? s.cardRead : cn("ring-1", s.card)),
      )}
      onClick={() => {
        if (onOpen) onOpen();
        else if (!msg.read && actions.length === 0) markRead(msg.id);
      }}
    >
      <TypeIcon type={msg.type} />

      <div className="flex-1 min-w-0">
        <p className={cn("text-xs leading-snug", msg.read ? "text-foreground/70" : "text-foreground font-medium")}>
          {msg.title}
        </p>
        {msg.body && bodyExpanded && (
          msg.bodyMarkdown ? (
            <div className="mt-0.5">
              <PluginReadme markdown={msg.body} />
            </div>
          ) : (
            <p className="text-[11px] text-muted mt-0.5 leading-relaxed whitespace-pre-line break-words">{msg.body}</p>
          )
        )}
        {compact && msg.body && (
          <button
            type="button"
            className="mt-1 text-[10px] text-info-text hover:text-info/80"
            onClick={(e) => {
              e.stopPropagation();
              setBodyExpanded((expanded) => !expanded);
            }}
          >
            {bodyExpanded
              ? t("messages.collapse")
              : t("messages.expand")}
          </button>
        )}
        <p className="text-[10px] text-muted/60 mt-1">{timeAgo(msg.timestamp, t)}</p>

        {actions.length > 0 && (
          <div className="flex gap-2 mt-2">
            {actions.map(({ action, handler }, i) => {
              const isLoading = loadingAction === action.label;
              const btnVariant = action.variant ?? "primary";
              return (
                <button
                  key={i}
                  type="button"
                  disabled={isLoading}
                  onClick={(e) => {
                    e.stopPropagation();
                    setLoadingAction(action.label);
                    Promise.resolve(handler.call(undefined)).finally(() => {
                      setLoadingAction(null);
                    });
                  }}
                  className={cn(
                    "px-3 py-1.5 text-[11px] font-medium rounded-lg transition-all duration-200",
                    "active:scale-95 disabled:opacity-60",
                    btnVariant === "primary" &&
                      "bg-primary text-primary-foreground hover:bg-primary/90",
                    btnVariant === "secondary" &&
                      "bg-default-200 text-foreground hover:bg-default-300",
                    btnVariant === "danger" &&
                      "bg-danger text-white hover:bg-danger/90",
                  )}
                >
                  {isLoading ? (action.loadingLabel ?? t("messages.loading")) : action.label}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {msg.dismissable !== false && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            removeMessage(msg.id);
          }}
          className="opacity-0 group-hover:opacity-100 hover-reveal shrink-0 h-6 w-6 sm:h-5 sm:w-5 flex items-center justify-center rounded text-muted/50 hover:text-foreground transition-all"
          aria-label={t("messages.dismiss")}
        >
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
            <path d="M2 2l6 6M8 2 2 8" />
          </svg>
        </button>
      )}
    </div>
  );
}
