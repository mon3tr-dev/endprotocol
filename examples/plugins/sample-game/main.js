// 示例插件入口（纯 ESM，无需打包）。
//
// 插件运行时会把宿主的能力通过 ctx 注入：
// - ctx.api：宿主 React / 原生玻璃 UI 组件 / 图标 / 路由 / 配置 / 账户 / 启动器服务
// - ctx.registerPage / ctx.registerGame / ctx.registerSlot：注册可热插拔的扩展点
// - ctx.effect / ctx.onDispose：生命周期回收（卸载插件时自动执行）
// - ctx.config：插件专属持久化配置
// - ctx.registerLocales / ctx.t：插件文案

export default {
  async apply(ctx) {
    const { api } = ctx;
    const React = api.React;
    const h = React.createElement;
    const {
      GlassCard,
      GlassButton,
      GlassInput,
      GlassChip,
    } = api.ui;

    // ===== 1. 插件文案 =====
    ctx.registerLocales({
      zh: {
        "page.title": "示例数据栏目",
        "page.subtitle": "这是由插件注册的数据页面，会自动出现在侧栏与移动端导航中。",
        "page.placeholder": "写一条示例记录…",
        "page.add": "添加",
        "page.empty": "还没有记录，添加一条试试。",
        "page.delete": "删除",
        "page.saved": "已保存",
        "slot.title": "示例游戏插件",
        "slot.desc": "该分区由插件通过 settings.sections 槽位挂载。",
        "slot.reset": "清空示例数据",
        "launch_message": "示例游戏已启动（演示逻辑）",
        "installing_stage": "模拟安装示例游戏中…",
        "installed_message": "示例游戏安装完成（演示逻辑）",
        "verified_message": "示例游戏校验通过（演示逻辑）",
      },
      en: {
        "page.title": "Sample Data Page",
        "page.subtitle": "This data page is registered by a plugin and appears in sidebar and mobile navigation.",
        "page.placeholder": "Write a sample note…",
        "page.add": "Add",
        "page.empty": "No notes yet. Add one to try it out.",
        "page.delete": "Delete",
        "page.saved": "Saved",
        "slot.title": "Sample Game Plugin",
        "slot.desc": "This section is mounted via the settings.sections slot.",
        "slot.reset": "Clear sample data",
        "launch_message": "Sample game launched (demo logic)",
        "installing_stage": "Simulating sample game install…",
        "installed_message": "Sample game installed (demo logic)",
        "verified_message": "Sample game verified (demo logic)",
      },
    });

    // ===== 2. 注册一个数据栏目页面（自动加入路由、侧栏、移动端导航） =====
    function SampleNotesPage({ api: host }) {
      const [notes, setNotes] = React.useState([]);
      const [text, setText] = React.useState("");
      const [loaded, setLoaded] = React.useState(false);

      React.useEffect(() => {
        let active = true;
        ctx.config.get("notes").then((stored) => {
          if (!active) return;
          if (Array.isArray(stored)) setNotes(stored);
          setLoaded(true);
        });
        return () => {
          active = false;
        };
      }, []);

      const save = (next) => {
        setNotes(next);
        void ctx.config.set("notes", next);
      };

      const addNote = () => {
        const value = text.trim();
        if (!value) return;
        save([
          ...notes,
          { id: Date.now().toString(36), text: value, at: new Date().toLocaleString() },
        ]);
        setText("");
      };

      return h(
        "div",
        { className: "h-full overflow-y-auto px-4 py-5 sm:px-6" },
        h(
          "div",
          { className: "mx-auto max-w-3xl space-y-4" },
          h(
            "div",
            { className: "space-y-1" },
            h(
              "div",
              { className: "flex items-center gap-2" },
              h(host.icons.PluginIcon, { className: "h-5 w-5 text-foreground" }),
              h(
                "h1",
                { className: "text-xl font-semibold text-foreground" },
                ctx.t("page.title"),
              ),
            ),
            h("p", { className: "text-sm text-muted" }, ctx.t("page.subtitle")),
          ),
          h(
            GlassCard,
            { className: "glass-surface border border-separator/60 p-4 space-y-3" },
            h(
              "div",
              { className: "flex flex-wrap items-center gap-2" },
              h(GlassInput, {
                value: text,
                onValueChange: setText,
                placeholder: ctx.t("page.placeholder"),
                className: "min-w-0 flex-1",
                onKeyDown: (e) => {
                  if (e.key === "Enter") addNote();
                },
              }),
              h(
                GlassButton,
                { variant: "primary", onPress: addNote, isDisabled: !text.trim() },
                ctx.t("page.add"),
              ),
            ),
            !loaded
              ? h("div", { className: "text-xs text-muted" }, "…")
              : notes.length === 0
                ? h("div", { className: "text-xs text-muted py-6 text-center" }, ctx.t("page.empty"))
                : h(
                    "div",
                    { className: "space-y-2" },
                    notes.map((note) =>
                      h(
                        "div",
                        {
                          key: note.id,
                          className: "flex items-center justify-between gap-3 rounded-xl bg-foreground/5 px-3 py-2",
                        },
                        h(
                          "div",
                          { className: "min-w-0 flex-1" },
                          h("div", { className: "text-sm text-foreground break-words" }, note.text),
                          h("div", { className: "text-[10px] text-muted" }, note.at),
                        ),
                        h(
                          GlassButton,
                          {
                            size: "sm",
                            variant: "tertiary",
                            onPress: () => save(notes.filter((item) => item.id !== note.id)),
                          },
                          ctx.t("page.delete"),
                        ),
                      ),
                    ),
                  ),
          ),
        ),
      );
    }

    ctx.registerPage({
      id: "notes",
      path: "/sample-notes",
      name: { zh: "示例数据栏目", en: "Sample Notes" },
      description: {
        zh: "插件注册的数据页面示例",
        en: "A plugin-registered data page demo",
      },
      icon: "Star",
      order: 600,
      // 缺省 games = 对所有游戏可见
      component: SampleNotesPage,
    });

    // ===== 3. 注册一个插件游戏（复用原生切换栏 / 游戏页 / 操作面板） =====
    ctx.registerGame({
      id: "sample-quest",
      name: { zh: "示例冒险", en: "Sample Quest" },
      icon: { asset: "icon.svg" },
      order: 50,
      dx11: false,
      channels: [
        { id: "sample_cn", label: { zh: "示例 国服", en: "Sample CN" }, short: "样" },
        { id: "sample_intl", label: { zh: "示例 国际服", en: "Sample Global" }, short: "SI" },
      ],
      defaultChannel: "sample_cn",
      // 游戏页的背景 / 横幅 / 公告数据（这里直接读取插件自带资源）
      pageData: async ({ channel }) => {
        const [banner, icon] = await Promise.all([
          ctx.readAsset("banner.svg"),
          ctx.readAsset("icon.svg"),
        ]);
        return {
          background: { image_url: banner, video_url: null },
          banners: [
            { image_url: banner, jump_url: "https://example.com" },
          ],
          announcements: [
            {
              category: channel === "sample_intl" ? "Notice" : "公告",
              title:
                channel === "sample_intl"
                  ? "Sample Quest global launch"
                  : "示例冒险正式上线",
              date: "2026-12-27",
              jump_url: "https://example.com",
            },
          ],
          sidebars: [
            {
              media: icon,
              display_type: "image",
              title: "示例冒险",
              qr_url: "",
              jump_url: "https://example.com",
              need_token: false,
            },
          ],
        };
      },
      // 启动器逻辑（原生面板会根据这些回调自动渲染按钮与状态）
      launcher: {
        status: async ({ installPath }) => ({
          installed: Boolean(installPath),
          running: false,
          localVersion: installPath ? "1.0.0" : null,
        }),
        launch: async ({ installPath, channel }) => {
          ctx.logger.info(`launch sample-quest at ${installPath} (${channel})`);
          return { success: true, message: ctx.t("launch_message") };
        },
        install: async ({ onProgress }) => {
          for (let i = 1; i <= 5; i += 1) {
            await new Promise((resolve) => setTimeout(resolve, 200));
            onProgress?.({
              downloaded: i * 10,
              total: 50,
              stage: ctx.t("installing_stage"),
            });
          }
          return { success: true, message: ctx.t("installed_message") };
        },
        verify: async () => ({
          success: true,
          message: ctx.t("verified_message"),
        }),
        actions: [
          {
            id: "website",
            label: { zh: "打开示例官网", en: "Open website" },
            tone: "default",
            run: ({ api: host }) => host.openInAppBrowser("https://example.com"),
          },
        ],
      },
    });

    // ===== 4. 扩展设置页（槽位） =====
    ctx.registerSlot({
      id: "settings-sample",
      slot: "settings.sections",
      order: 100,
      component: function SampleSettingsSlot({ api: host }) {
        return h(
          GlassCard,
          { className: "glass-surface border border-separator/60 p-4 space-y-2" },
          h(
            "div",
            { className: "flex items-center gap-2" },
            h(host.icons.PluginIcon, { className: "h-4 w-4 text-foreground" }),
            h("span", { className: "text-sm font-semibold text-foreground" }, ctx.t("slot.title")),
            h(GlassChip, { color: "primary" }, ctx.t("page.saved")),
          ),
          h("p", { className: "text-xs text-muted" }, ctx.t("slot.desc")),
          h(
            GlassButton,
            {
              size: "sm",
              variant: "secondary",
              onPress: () => {
                void ctx.config.remove("notes");
              },
            },
            ctx.t("slot.reset"),
          ),
        );
      },
    });

    // ===== 5. 生命周期：cleanup 会在插件停用 / 重载 / 卸载时自动执行 =====
    ctx.effect(() => {
      ctx.logger.info("sample-game activated");
      return () => {
        ctx.logger.info("sample-game disposed");
      };
    });
  },
};
