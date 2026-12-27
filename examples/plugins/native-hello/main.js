// 前端插件入口：通过 ctx.api.native 调用同插件目录内的 Rust 原生后端。
// 原生后端运行在独立子进程，所有能力调用都由主进程按授权裁决。

export default {
  async apply(ctx) {
    const React = ctx.api.React;
    const h = React.createElement;
    const { GlassCard, GlassButton } = ctx.api.ui;
    const { useState, useEffect } = React;

    ctx.registerLocales({
      zh: {
        "title": "原生后端示例",
        "desc": "Rust cdylib 在独立子进程中运行，主进程逐次裁决其权限。",
        "ping": "调用 Rust ping",
        "config": "写入插件配置",
        "selected": "查询当前账户（脱敏）",
        "loading": "调用中…",
      },
      en: {
        "title": "Native Backend Sample",
        "desc": "A Rust cdylib runs in an isolated child process; the host checks every capability call.",
        "ping": "Call Rust ping",
        "config": "Write plugin config",
        "selected": "Get selected account (redacted)",
        "loading": "Calling…",
      },
    });

    function NativeDemoPage() {
      const [output, setOutput] = useState("");
      const [busy, setBusy] = useState(false);

      useEffect(() => {
        if (!ctx.api.native) {
          setOutput("Native capability is not granted. Approve it in /plugins first.");
        }
      }, []);

      const callNative = async (method, payload) => {
        if (!ctx.api.native) return;
        setBusy(true);
        try {
          const result = await ctx.api.native.call(method, payload);
          setOutput(JSON.stringify(result, null, 2));
        } catch (error) {
          setOutput(String(error?.message ?? error));
        } finally {
          setBusy(false);
        }
      };

      return h(
        "div",
        { className: "space-y-4 p-2" },
        h(
          GlassCard,
          { className: "p-4 space-y-3" },
          h("h2", { className: "text-base font-semibold" }, ctx.t("title")),
          h("p", { className: "text-xs text-muted" }, ctx.t("desc")),
          h(
            "div",
            { className: "flex flex-wrap gap-2" },
            h(
              GlassButton,
              { size: "sm", isDisabled: busy, onPress: () => callNative("ping", { from: "frontend" }) },
              ctx.t("ping"),
            ),
            h(
              GlassButton,
              {
                size: "sm",
                isDisabled: busy,
                onPress: () => callNative("config_set", { key: "plugin_config.native-hello.lastPing", value: Date.now() }),
              },
              ctx.t("config"),
            ),
            h(
              GlassButton,
              { size: "sm", isDisabled: busy, onPress: () => callNative("selected_account", {}) },
              ctx.t("selected"),
            ),
          ),
          h(
            "pre",
            {
              className:
                "max-h-64 overflow-auto rounded-lg bg-foreground/5 p-3 text-xs text-foreground",
            },
            output || (busy ? ctx.t("loading") : ""),
          ),
        ),
      );
    }

    ctx.registerPage({
      id: "native-demo",
      path: "/native-hello",
      name: { zh: "原生后端示例", en: "Native Backend Sample" },
      icon: "Gamepad",
      order: 700,
      component: NativeDemoPage,
    });
  },
};
