import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { addMessage } from "@/utils/messageStore";

interface TurnstileRenderOptions {
  sitekey: string;
  action?: string;
  theme?: "light" | "dark" | "auto";
  callback?: (token: string) => void;
  "expired-callback"?: () => void;
  "error-callback"?: () => void;
  "timeout-callback"?: () => void;
}

interface TurnstileApi {
  render: (container: HTMLElement, options: TurnstileRenderOptions) => string;
  remove: (widgetId: string) => void;
  reset: (widgetId: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let scriptPromise: Promise<void> | null = null;

function loadTurnstileScript(): Promise<void> {
  if (window.turnstile) return Promise.resolve();
  if (!scriptPromise) {
    scriptPromise = new Promise<void>((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      script.async = true;
      script.defer = true;
      script.onload = () => resolve();
      script.onerror = () => {
        scriptPromise = null;
        reject(new Error("Failed to load Turnstile"));
      };
      document.head.appendChild(script);
    });
  }
  return scriptPromise;
}

export interface TurnstileWidgetProps {
  siteKey: string;
  action: "login" | "register" | "avatar";
  theme?: "light" | "dark" | "auto";
  onToken: (token: string) => void;
  onError?: () => void;
}

/** 桌面端 Turnstile 人机验证组件（显式渲染，随主题切换重建）。 */
export function TurnstileWidget({
  siteKey,
  action,
  theme = "auto",
  onToken,
  onError,
}: TurnstileWidgetProps) {
  const { t } = useTranslation();
  const containerRef = useRef<HTMLDivElement>(null);
  const onTokenRef = useRef(onToken);
  const onErrorRef = useRef(onError);

  useEffect(() => {
    onTokenRef.current = onToken;
    onErrorRef.current = onError;
  }, [onToken, onError]);

  useEffect(() => {
    let cancelled = false;
    let widgetId: string | null = null;
    const reportError = () => {
      onTokenRef.current("");
      onErrorRef.current?.();
    };

    loadTurnstileScript()
      .then(() => {
        if (cancelled || !containerRef.current || !window.turnstile) return;
        widgetId = window.turnstile.render(containerRef.current, {
          sitekey: siteKey,
          action,
          theme,
          callback: (token) => onTokenRef.current(token),
          "expired-callback": () => onTokenRef.current(""),
          "timeout-callback": () => onTokenRef.current(""),
          "error-callback": reportError,
        });
      })
      .catch(() => {
        if (!cancelled) {
          addMessage({
            type: "urgent",
            title: t("cloud_page.turnstile.load_failed"),
            tag: "cloud:turnstile-load",
          });
          reportError();
        }
      });

    return () => {
      cancelled = true;
      if (widgetId && window.turnstile) {
        try {
          window.turnstile.remove(widgetId);
        } catch {
          // Widget may already be removed during fast route changes.
        }
      }
    };
  }, [siteKey, action, theme, t]);

  return <div ref={containerRef} className="min-h-[65px]" />;
}
