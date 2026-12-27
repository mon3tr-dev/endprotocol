# 插件系统开发指南

EndProtocol 的插件系统参考 Cordis / DeepSeek Harness 的「一切皆插件」模型：

- **可逆注册**：插件通过 `ctx` 注册页面、游戏、槽位、事件、配置，全部挂在插件的 effect 作用域下，停用 / 重载 / 卸载时自动按逆序回收；
- **热插拔**：运行时启用 / 停用 / 重载 / 卸载 / 安装，**无需重启应用**；插件目录文件发生变化会被自动检测并热重载；
- **复用原生 UI**：插件通过宿主注入的 `ctx.api` 使用同一份 React、原生玻璃组件、图标、路由、配置与账户服务，无需自带依赖或打包。

---

## 1. 架构与文件位置

| 层 | 文件 | 职责 |
| --- | --- | --- |
| 后端存储 | `src-tauri/src/services/plugin_service.rs`、`commands/plugin.rs` | 扫描插件目录、读取入口源码 / 资源、安装（文件夹 / zip）、卸载、HTTP 代理 |
| 前端 IPC | `src/utils/pluginService.ts` | 封装 `plugin_*` 命令 |
| 类型 | `src/plugins/types.ts` | 清单、上下文、页面 / 游戏 / 槽位定义、HostApi |
| 运行时 | `src/plugins/runtime.ts` | 生命周期、依赖解析、Blob 动态导入、enabled 状态持久化、目录轮询热重载 |
| 注册表 | `src/plugins/registry.ts` | 页面 / 槽位 / 事件总线（React 订阅） |
| 游戏注册表 | `src/plugins/gameRegistry.ts` | 内置 + 插件游戏的统一动态注册表 |
| 宿主 API | `src/plugins/hostApi.ts` | `ctx.api` 暴露的原生能力集合 |
| 页面宿主 | `src/components/plugin-page-host.tsx`、`plugin-slot.tsx`、`plugin-error-boundary.tsx` | 渲染插件页面 / 槽位并隔离错误 |
| 插件游戏面板 | `src/components/plugin-game-action-panel.tsx` | 插件游戏的 HUD 原生操作面板 |
| 管理界面 | `src/pages/plugins.tsx`（路由 `/plugins`） | 安装、启停、重载、卸载、查看错误 |
| 示例插件 | `examples/plugins/sample-game/` | 页面 + 游戏 + 槽位完整示例 |

插件目录：`<app_data_dir>/plugins/<plugin-id>/`（应用内「插件」页可一键打开）。

内置插件位于 `src/plugins/builtin/<id>/index.tsx`，与外部插件走同一套运行时与管理界面（Vite 自动发现，不存在时不加载）。

---

## 2. 插件包结构

```
my-plugin/
├─ plugin.json      # 清单（必需）
├─ main.js          # 入口脚本（清单 entry 指定，默认 main.js）
├─ README.md        # 可选：插件介绍，插件管理页点击「插件介绍」展开渲染 Markdown
└─ icon.svg / ...   # 可选资源，通过 ctx.readAsset 读取；也可作为清单 icon
```

### plugin.json

```json
{
  "id": "my-plugin",                 // 唯一标识：小写字母/数字/-/_，同时是安装目录名
  "name": { "zh": "我的插件", "en": "My Plugin" },
  "description": { "zh": "…", "en": "…" },
  "version": "1.0.0",
  "author": "…",
  "entry": "main.js",
  "icon": { "asset": "icon.svg" },   // 自定义图标：插件目录内资源，或外部 URL / data URL
  "dependencies": ["other-plugin"],  // 可选：先加载的插件 id
  "homepage": "https://…",
  "update": {                        // 可选：更新服务器（也可直接写 URL 字符串）
    "url": "https://example.com/my-plugin/update.json",
    "auto": true,                    // 发现新版本自动更新，默认 true
    "intervalHours": 24              // 自动检查间隔（小时），默认 24
  }
}
```

### 入口模块契约

外部插件是**纯 ESM 脚本**（无需打包，也不能直接 `import "react"`，React 等依赖从 `ctx.api` 获取）：

```js
export default {
  async apply(ctx) {
    // 注册页面 / 游戏 / 槽位 / 监听 / 副作用…
    // 可返回 cleanup 函数；ctx.effect(...) / ctx.onDispose(...) 也会自动回收
  },
};
```

也支持 `export function apply(ctx) {}`、`export default function(ctx) {}`、`export async function apply(ctx) {}`。

内置插件（TSX）导出：

```ts
export const manifest = { id: "my-builtin", name: { zh: "内置示例" }, version: "1.0.0" };
export function apply(ctx: PluginContext) { /* … */ }
```

---

## 3. 插件上下文 `ctx`

| 成员 | 说明 |
| --- | --- |
| `ctx.id` / `ctx.manifest` | 当前插件标识与清单 |
| `ctx.api` | 宿主 API（见下节） |
| `ctx.registerPage(definition)` | 注册数据栏目页面，返回 dispose |
| `ctx.registerGame(definition)` | 注册游戏（启动器 + 数据），返回 dispose |
| `ctx.registerSlot(definition)` | 注册槽位组件，返回 dispose |
| `ctx.registerLocales({ zh, en })` | 注册插件文案（命名空间自动隔离），配合 `ctx.t(key)` |
| `ctx.t(key, options?)` | 读取插件自身文案 |
| `ctx.config.get(key?) / set(key, value) / remove(key) / onChange(cb)` | 插件专属持久化配置（存储键 `plugin_config.<id>.<key>`） |
| `ctx.effect(() => cleanup?)` | 执行副作用并登记清理函数 |
| `ctx.onDispose(fn)` | 登记清理函数 |
| `ctx.on(event, handler) / emit(event, payload)` | 插件事件总线 |
| `ctx.readAsset(relPath)` | 读取插件目录内资源，返回 data URL |
| `ctx.logger` / `ctx.configKey` | 日志（自动带插件前缀）/ 配置键前缀 |

宿主事件：`plugins:ready`、`plugin:activated`、`plugin:disabled`、`plugin:unloaded`、`plugin:uninstalled`、`game:changed`。

### 3.1 页面贡献（数据栏目页面）

```js
ctx.registerPage({
  id: "notes",                       // 小写字母/数字/-/_
  path: "/my-notes",                 // 必须以 / 开头，不能与内置路由冲突
  name: { zh: "我的数据", en: "My Data" },
  description: { zh: "…" },
  icon: "Star",                      // 宿主图标名（Star / Chart / Gamepad / Folder…）或 React 组件
  order: 600,                        // 导航排序（越小越靠前）
  nav: true,                         // 缺省 true；false 表示不出现在导航、仅路由可访问
  games: ["endfield"],               // 可选：仅在这些游戏下可见；缺省/空数组 = 所有游戏
  component: MyPage,                 // props: { pluginId, pageId, api }
});
```

宿主自动完成：动态路由注册、侧栏导航项（支持拖拽排序，顺序持久化）、移动端「更多」与「我的」入口、按游戏过滤、页面级错误边界。若页面声明了插件游戏 id（如 `games: ["my-game"]`），不会被当前森空岛账户的游戏过滤掉。

### 3.2 游戏贡献（启动器 + 数据）

```js
ctx.registerGame({
  id: "my-game",
  name: { zh: "我的游戏", en: "My Game" },
  icon: { asset: "icon.svg" },       // 也会被异步读取为 data URL；或直接给 URL
  order: 50,                         // 游戏切换栏顺序（内置：终末地 0、明日方舟 10）
  dx11: false,
  channels: [
    { id: "my_cn", label: { zh: "国服", en: "CN" }, short: "国" },
    { id: "my_intl", label: { zh: "国际服", en: "Global" }, short: "G" },
  ],
  defaultChannel: "my_cn",
  // 游戏页数据：背景 / 横幅 / 公告 / 右侧社媒栏
  pageData: async ({ game, channel, api }) => ({
    background: { image_url: "…", video_url: null },
    banners: [{ image_url: "…", jump_url: "…" }],
    announcements: [{ category: "公告", title: "…", date: "2026-01-01", jump_url: "…" }],
    sidebars: [],
  }),
  launcher: {
    status: async ({ installPath, channel }) => ({ installed: true, running: false, localVersion: "1.0.0" }),
    detectChannel: async ({ installPath }) => "my_cn",
    launch: async ({ installPath, channel, dx11 }) => ({ success: true, message: "已启动" }),
    stop: async () => true,
    install: async ({ onProgress }) => { onProgress?.({ downloaded: 1, total: 2, stage: "…" }); return { success: true }; },
    verify: async () => ({ success: true }),
    actions: [{ id: "website", label: { zh: "官网" }, tone: "default", run: ({ api }) => {} }],
    // panel: MyPanel, // 可选：完全自定义面板，props 见 PluginGamePanelProps
  },
});
```

注册后宿主原生 UI 自动生效（热卸载时随之移除）：

- 左侧**游戏切换栏**新增条目（图标、名称、安装状态）；
- 标题栏游戏名、启动器整页推移、`readGameInstallPath/readGameChannel` 配置按 `_<gameId>` 分区读写；
- **游戏页**：`pageData` 提供背景 / 横幅 / 公告 / 侧栏；
- **操作面板**：`GameActionPanel` 自动切换为 `PluginGameActionPanel`，复用 HUD 玻璃材质、目录选择、渠道切换、启动 / 停止 / 安装 / 校验与进度条；`launcher.panel` 可完全接管面板；
- 当前选中的插件游戏被卸载时自动回退到第一个可用游戏。

### 3.3 槽位

当前提供 `settings.sections`（设置页底部）。后续可扩展更多槽位名：

```js
ctx.registerSlot({
  id: "my-settings",
  slot: "settings.sections",
  order: 100,
  component: ({ pluginId, api, props }) => /* ReactElement */,
});
```

### 3.4 插件介绍（README.md）与自定义图标

- 在插件目录放置 `README.md`（或 `readme.md`）；在插件管理页**点击插件卡片**会打开插件详情弹窗，展示插件信息、目录、更新源以及 `README.md` 介绍内容（支持标题、段落、粗体 / 斜体 / 删除线、行内代码、代码块、列表、引用、分割线、链接与图片；原始 HTML 会被转义，外部链接走应用内浏览器）。没有 README 时详情页显示「暂无介绍」。
- 自定义图标在清单的 `icon` 中声明：`{ "asset": "icon.svg" }` 读取插件目录内资源（自动转 data URL），也可以直接填外部 URL / data URL；管理页列表会优先展示该图标，未提供时回退到默认插件图标。
- README 与图标都不需要额外构建步骤，修改后保存文件即可被目录监听热更新。

### 3.5 更新服务器与自动更新

清单中声明 `update` 后，插件运行时会按 `intervalHours`（默认 24 小时）自动检查更新，发现新版本且 `auto` 不为 `false` 时自动下载并热更新（停用旧版本 → 替换文件 → 重新激活）；也可在插件管理页手动点击「检查更新」/「更新到 vX」。

更新服务器返回的 JSON（更新 meta）格式：

```json
{
  "id": "my-plugin",                       // 可选；存在时会校验必须与插件 id 一致
  "version": "1.2.0",                      // 最新版本号（semver 比较，支持 v 前缀与预发布标签）
  "zipUrl": "https://…/my-plugin-1.2.0.zip", // 新版插件包（与插件目录结构一致的 zip），支持相对 URL
  "sha256": "…",                           // 可选：下载包 SHA-256，校验不通过会中止更新
  "changelog": "## 更新内容\n- …",          // 可选
  "publishedAt": "2026-12-27"              // 可选
}
```

- 更新包 zip 的根目录直接是插件内容（或包一层顶级目录），内部 `plugin.json` 的 `id` 必须与正在更新的插件一致。
- 下载与校验由 Rust 后端完成（`plugin_install_url`，复用全局代理），成功后自动热重载；失败会以消息中心警告提示，不会破坏当前已安装版本。
- 若 `update.auto` 为 `false`，检查到新版本只展示「可更新」徽标和更新按钮，由用户手动确认。
- 安全提示：**每次**通过「从文件夹安装」或「从压缩包安装」添加第三方插件前，应用都会弹出风险警告，说明第三方插件不受官方监管与审核、需自行承担可能的后果，用户确认后才会继续。

---

## 4. 宿主 API `ctx.api`

| 成员 | 说明 |
| --- | --- |
| `api.React` / `api.createElement` / `api.Fragment` | 宿主 React 实例（**必须用它创建元素**，保证 hooks/context 一致） |
| `api.ui` | 原生玻璃组件：`GlassCard`、`GlassButton`、`GlassInput`、`GlassSwitch`、`GlassChip`、`GlassSelect`、`GlassSpinner`、`GlassSkeleton`、`GlassTooltip`、`GlassAlertDialog`… 以及 `cn` |
| `api.icons` | 宿主图标组件集合（`PluginIcon`、`ChartIcon`、`GamepadIcon`、`StarIcon`、`FolderIcon`、`PlayIcon`、`RefreshIcon`…） |
| `api.router` | `Link`、`NavLink`、`useNavigate`、`useLocation`、`useParams`、`useSearchParams` |
| `api.i18n.useTranslation` | 宿主的 react-i18next hook |
| `api.services.config` | 宿主配置读写 `get/set/remove` |
| `api.services.accounts` | `getAccounts()`、`getSelectedAccount()` |
| `api.services.messages.addMessage` | 写入通知中心 / 弹出消息 |
| `api.services.launcher` | `launcherService` 全部导出（目录选择、启动器工具等） |
| `api.invoke` / `api.listen` | Tauri 命令调用 / 事件订阅 |
| `api.http(options)` / `api.fetchJson(url, options?)` | 由 Rust 代发 HTTP（复用全局代理，绕过 WebView CORS；可选 `responseType: "base64"`） |
| `api.openInAppBrowser(url)` | 在应用内嵌浏览器打开链接 |
| `api.readAsset(pluginId, path)` | 读取插件资源 data URL |
| `api.logger` / `api.resolveLocalized(text, lang)` / `api.formatBytes(n)` | 日志 / 多语言解析 / 字节格式化 |

> ⚠️ 不要使用自带打包的 React；组件内统一 `const React = ctx.api.React`。`api.http` 由宿主后端发起请求，插件数据逻辑可借此访问任意远程 API。

---

## 5. 热插拔机制

1. **首屏加载**：`main.tsx` 在渲染前 `await initPluginSystem()`，读取 `plugin_enabled` 配置、加载内置插件、扫描本地插件目录并激活已启用插件。
2. **运行时操作**（`/plugins` 页面或 `runtime.ts` API）：
   - `enablePlugin(id)` / `disablePlugin(id)`：执行 / 回收插件全部注册，持久化到配置键 `plugin_enabled`；
   - `reloadPlugin(id)`：回收后重新读取磁盘源码（新 Blob URL 动态 import）并激活；
   - `installPluginFromFolderPath` / `installPluginFromZipPath` / `uninstallPluginById`；
   - `refreshExternalPlugins()`：重新扫描目录。
3. **目录监听**：运行时每 2.5 秒（页面可见时）扫描插件目录指纹（清单 + 入口文件大小/修改时间），发现新增 / 修改 / 删除后自动加载、热重载或卸载。
4. **错误隔离**：插件加载 / `apply` 失败只标记该插件为 `error` 并在管理页展示错误，不影响宿主与其他插件；页面 / 槽位组件由 `PluginErrorBoundary` 包裹。
5. **依赖**：`manifest.dependencies` 按需先激活；依赖被停用 / 卸载时，依赖方会自动重载并报错提示。

后端命令：`plugin_list`、`plugin_get_source`、`plugin_read_asset`、`plugin_read_readme`、`plugin_install_folder`、`plugin_install_zip`、`plugin_install_url`、`plugin_uninstall`、`plugin_dir`、`plugin_http_request`、`plugin_pick_folder`、`plugin_pick_zip`。

---

## 6. 快速体验示例插件

1. 启动应用，进入侧栏「插件」（`/plugins`）；
2. 点击「从文件夹安装」，阅读并确认第三方插件风险警告后选择 `examples/plugins/sample-game`（或直接把它复制到插件目录后等待自动识别）；
3. 安装后立即生效：
   - 侧栏出现「示例数据栏目」页面（`/sample-notes`，数据存 `plugin_config.sample-game.notes`）；
   - 启动器左侧切换栏出现「示例冒险」，游戏页有背景 / 横幅 / 公告，右下面板可模拟启动、校验、安装并显示进度；
   - 设置页底部出现插件设置分区；
   - 插件列表展示示例插件自定义图标，点击插件卡片打开详情弹窗并渲染 `README.md`；
4. 在「插件」页可随时停用 / 重载 / 卸载，界面即时回收，无需重启。

---

## 7. 注意事项

- 插件是受信任代码，与宿主运行在同一 WebView，拥有宿主 API 的全部能力；请只安装可信来源的插件。
- 页面 `path`、页面 `id`、游戏 `id`、渠道 `id` 均需全局唯一；`endfield` / `arknights` 为保留游戏 id。
- 插件组件崩溃不会带崩宿主，但请在 `apply` 内自行处理异步错误；未捕获错误会标记插件为 `error`。
- 若插件需要调用后端未暴露的能力，优先使用 `api.http` / `api.invoke` 已有命令；真正需要新原生能力时再扩展 `commands/plugin.rs` 与 `hostApi.ts`。
