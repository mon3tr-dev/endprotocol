# 通用 UI 组件库 — 文件功能参考

> 逐文件精读源码生成。行号基于当前工作区版本，仅用于快速定位。
> 覆盖 `src/components/ui/` 全部 38 个文件（新增 `radio-group.tsx`、`game-badge.tsx`） + `src/components/` 下 3 个基础文件（共 41 个），以及 `src/components/crash-report-host.tsx` 崩溃提示宿主。

## `src/components/ui/account-avatar.tsx`
**职责**：账户头像组件，图片加载失败时回退为首字母占位符。
**导出**：`AccountAvatar`
**主要依赖**：`@/utils/imageLoader`（`Img` 图片组件）、`clsx`

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `SIZE_CLASS` | account-avatar.tsx:11 | size → 宽高/字号映射（xs 32px ~ xl 80px） |
| `AccountAvatar` | account-avatar.tsx:19 | 主组件。关键 props：`src`（可选图片地址）、`alt`（必填，兼作回退首字母来源）、`size`（`xs/sm/md/lg/xl`，默认 `md`）、`className` |

**备注**：`onError` 时隐藏图片并把父节点文本设为 `alt` 首字母大写（account-avatar.tsx:40-45）；图片类名固定带 `avatar-feather`。原先的 `showActiveIndicator`（右下角绿色激活圆点）已随「切换账户」弹窗改用行尾 `ACTIVE` 徽章表达选中态而移除。

## `src/components/ui/alert.tsx`
**职责**：行内警示条，按 `status` 切换边框与指示点配色，复合组件结构（容器 + 指示点 + 内容 + 描述）。
**导出**：`Alert`、`GlassAlert`（`Alert` 的别名）、类型 `GlassAlertStatus`、`GlassAlertProps`
**主要依赖**：`react`（createContext/useContext）、`@/lib/utils`（`cn`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `GlassAlertStatus` | alert.tsx:4 | 类型：`default / success / warning / danger` |
| `GlassAlertProps` | alert.tsx:6 | 继承 `HTMLAttributes<HTMLDivElement>`，新增 `status` |
| `AlertCtx` | alert.tsx:10 | 内部 Context，向子件传递 status |
| `borderTone` / `dotTone` | alert.tsx:12 / alert.tsx:19 | status → 边框文字色 / 圆点色映射 |
| `Alert` | alert.tsx:26 | 根容器，`role="alert"`，毛玻璃背景；props：`status`（默认 `default`）、`className`、`children` |
| `Alert.Indicator` | alert.tsx:43 | 8px 圆点，颜色跟随 Context status；props：`className` |
| `Alert.Content` | alert.tsx:48 | 可伸缩内容区（`min-w-0 flex-1`） |
| `Alert.Description` | alert.tsx:52 | `text-sm` 段落文本 |
| `GlassAlert` | alert.tsx:60 | `Alert` 的别名导出 |

**备注**：子件通过 Context 自动继承 status，`Indicator` 无需再传色。

## `src/components/ui/app-icon.tsx`
**职责**：项目级图标注册表——把 lucide 图标包成带动效的 MorphIcon 组件；同时含一个独立的 `StatusDot` 实现。
**导出**：17 个图标组件 + `StatusDot`
**主要依赖**：`lucide`（注意包名是 `lucide` 而非 `lucide-react`）、`@/components/morph-icon`（`createMorphIcon`）、`clsx`

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `RefreshIcon` | app-icon.tsx:23 | 刷新（RefreshCw） |
| `ChevronLeftIcon` | app-icon.tsx:24 | 左箭头 |
| `ChevronRightIcon` | app-icon.tsx:25 | 右箭头 |
| `ChevronDownIcon` | app-icon.tsx:26 | 下箭头（`select.tsx` 用作下拉指示） |
| `CloseIcon` | app-icon.tsx:27 | 关闭（X） |
| `PlusIcon` | app-icon.tsx:28 | 加号 |
| `EditIcon` | app-icon.tsx:29 | 编辑（Pencil） |
| `CheckIcon` | app-icon.tsx:30 | 勾选 |
| `SwitchIcon` | app-icon.tsx:31 | 切换（ArrowLeftRight） |
| `MinimizeIcon` | app-icon.tsx:32 | 最小化（Minus） |
| `MaximizeIcon` | app-icon.tsx:33 | 最大化（Square） |
| `RestoreIcon` | app-icon.tsx:34 | 还原（Copy） |
| `MenuIcon` | app-icon.tsx:35 | 菜单（汉堡） |
| `BellIcon` | app-icon.tsx:36 | 铃铛 |
| `LinkIcon` | app-icon.tsx:37 | 链接（Link2） |
| `UnlinkIcon` | app-icon.tsx:38 | 断开链接 |
| `InfoIcon` | app-icon.tsx:39 | 信息 |
| `GlobeIcon` | app-icon.tsx:40 | 地球（网络/从系统读取代理） |
| `LoadingIcon` | app-icon.tsx:41 | 加载圆环（`LoaderCircle`，配 `animate-spin` 使用） |
| `StatusDot` | app-icon.tsx:43 | 状态圆点。props：`tone`（`success/warning/danger/default`）、`pulse`（默认 `false`，`animate-ping` 光晕）、`size`（`sm 8px / md 12px / lg 16px`，默认 `md`）、`className` |

**备注**：与 `status-dot.tsx` 的 `StatusDot` 同名但 API 不同（此处支持 `size` 用 `pulse`，彼处固定 12px 用 `ping`），import 时注意路径。

## `src/components/ui/back-to-top.tsx`
**职责**：滚动容器的回到顶部悬浮球（Portal 到 body），默认显示滚动百分比，悬停切换为上箭头。
**导出**：`BackToTopFab`
**主要依赖**：`react-dom`（`createPortal`）、`@/lib/cn`、`morphicons/react`（`MorphIcon`）、`lucide`（`ArrowUp`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `BackToTopFab` | back-to-top.tsx:11 | props：`getContainer`（返回滚动容器的函数）、`className`。滚动超过 20% 显示（back-to-top.tsx:32）；点击平滑回顶（back-to-top.tsx:61） |

**备注**：用 `requestAnimationFrame` 轮询等待容器挂载（back-to-top.tsx:34-44）；固定定位 `right-6 z-[10003]`；文件头注释写"超过 50% 显示"，实际代码是 `p > 20`，以代码为准。

⚠️ **移动端（`<lg`）的 bottom 必须让开右下角的悬浮件**：`bottom-6 right-6` 的 48px 悬浮球会与其下方的悬浮控件**完全重合**，而本组件 `z-[10003]` 更高，会把对方整个盖住 —— 移动端点右下角变成"点了没反应"。现行写法为 `bottom-[calc(7rem+var(--safe-area-bottom))] lg:bottom-6`（`<lg` 抬到底部导航胶囊上方留出间隙，`lg` 及以上桌面没有底部导航，恢复 `bottom-6`）。`DashboardFAB`（`components/dashboard-fab.tsx`）是同一问题的既有解法，两者有同一套取值规则。

> **为什么是 7rem 而不是 6rem**：底部导航胶囊现在高 62px（52px 时滑块指示器的框线与图标/文字贴死，58px 仍只有 2dp，62px 实测留 4dp —— 详见 [components_sidebar_charts.md](components_sidebar_charts.md) 的 `mobile-bottom-nav` 一节）。胶囊顶边 = 安全区 + 8px 留白 + 62px ≈ 70px，本组件取 7rem（112px）留足余量。**胶囊高度变了，这里的值要跟着复核**（`DashboardFAB` 用 5.5rem，实测与胶囊间距 18dp）。

## `src/components/ui/badge.tsx`
**职责**：胶囊形标签（Chip/Badge），三维度变体：填充样式 x 尺寸 x 语义色。
**导出**：`Badge`、`GlassChip`（别名）、类型 `GlassChipTone`、`GlassChipProps`
**主要依赖**：`class-variance-authority`（cva）、`@/lib/utils`（`cn`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `GlassChipTone` | badge.tsx:4 | 语义色：`default/primary/success/warning/danger/accent` |
| `GlassChipProps` | badge.tsx:6 | 继承 `HTMLAttributes<HTMLSpanElement>` + cva VariantProps；`variant`（`soft/solid/outline`，默认 `soft`）、`size`（`sm/md/lg`，默认 `md`）、`color`（默认 `default`） |
| `badgeVariants` | badge.tsx:14 | cva 定义：基础类（`inline-flex rounded-full transition-all`）+ size 尺寸（sm h-5 / md h-6 / lg h-8） |
| `softTone` / `solidTone` / `outlineTone` | badge.tsx:45 / 54 / 63 | color → 三套填充/描边配色表 |
| `Badge` | badge.tsx:72 | 按 `variant` 选取配色表并合并类名渲染 `<span>` |
| `GlassChip` | badge.tsx:97 | `Badge` 别名（`status-badge.tsx` 经 glass 桶引用它） |

## `src/components/ui/button.tsx`
**职责**：按钮组件，提供基础版 `Button` 与增强版 `GlassButton`（loading / 图标-only / 前后置内容）。
**导出**：`Button`、`GlassButton`、`buttonVariants`、类型 `GlassButtonVariant`、`GlassButtonSize`、`GlassButtonProps`、`ButtonProps`
**主要依赖**：`react`（forwardRef）、`class-variance-authority`、`@/lib/utils`、`./spinner`（`GlassSpinner`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `GlassButtonVariant` | button.tsx:6 | `primary/secondary/tertiary/outline/ghost/danger` |
| `GlassButtonSize` | button.tsx:7 | `sm/md/lg` |
| `GlassButtonProps` | button.tsx:9 | 关键 props：`variant`（默认 `secondary`）、`size`（默认 `md`）、`isIconOnly`（方形图标按钮）、`isDisabled`、`isLoading`（前置 spinner 并禁用）、`fullWidth`、`onPress`（点击回调）、`startContent`/`endContent`（前后插槽节点） |
| `buttonVariants` | button.tsx:22 | cva 变体表；基础类含 hover `scale-105`、active `scale-95`、focus ring、disabled 50% 透明。**`lg-control` 玻璃底挂在 primary/secondary/outline/danger 四个变体上**（不含 ghost/tertiary）——历史上挂在基础类 + 用 `before:hidden` 隐藏 ghost/tertiary 的玻璃层，结果 `display:none` 连带杀死调用方经 `className` 追加的 `lg-material`（同属宿主的 `::before` 一票否决），导致账户胶囊等 ghost+lg-material 组合丢失玻璃底。**`primary`/`danger` 另加 `lg-solid`**：实底按钮的 `::before` 只留边缘高光、不铺玻璃填充，否则深色主题下 `--primary` 被 tint 压成灰紫，而前景按 `--primary-foreground`（indigo 上算出的近黑 `#0b0b0d`）落上去几乎读不出；顶光引用 `--lg-edge-glint`（柔光令牌，带 1px blur），不写死白色 rgba。**`secondary`/`outline` 的 hover/按压提亮改走 `lg-glass-interactive`**（`:hover`/`:active` 只给 `::before` 加 `filter: brightness()`），已不再写 `hover:brightness-105` / `active:brightness-95`——宿主一旦带 `filter` 就成为 backdrop root，按钮一悬停便从毛玻璃退化成半透明色块（见 [types_locales_styles.md](types_locales_styles.md) 的「backdrop root 约束」）；`primary`/`danger` 的 `hover:bg-*/90` 只改底色，不受此限 |
| `iconOnlySize` | button.tsx:72 | `isIconOnly` 时的方形尺寸：**窄屏 sm=40 / md=40 / lg=44，桌面 sm=32 / md=36 / lg=40**。图标按钮在触屏上必须够大 —— 24×24 的图标配 32px 的按钮，手指根本点不准（命中区下限见 globals.css 的 `.touch-target`） |
| `ButtonProps` | button.tsx:78 | 基础按钮 props（原生 button attrs + variant/size） |
| `Button` | button.tsx:82 | forwardRef；`type` 默认 `"button"`，`variant` 默认 `secondary`、`size` 默认 `md` |
| `GlassButton` | button.tsx:113 | forwardRef；按下态 = `disabled 或 isDisabled 或 isLoading`；渲染顺序 spinner → startContent → children → endContent |

**尺寸分档（移动端）**：`size` 变体的高度带 `sm:` 断点 —— 窄屏 sm=36 / md=40 / lg=44，桌面 sm=32 / md=36 / lg=40。触屏上按钮要更大才点得准，桌面端保持原尺寸（鼠标指针不需要大命中区）。

**备注**：`GlassButtonProps` 与 `ButtonProps` 是两套 props 不可混用（前者用 `onPress`/`isXxx` 命名，后者是原生属性）。

## `src/components/ui/card.tsx`
**职责**：卡片容器族——可按压卡片 `GlassCard`、静态卡片 `Card` 及其标题/描述/内容/页脚子件。
**导出**：`Card`、`CardHeader`、`CardTitle`、`CardDescription`、`CardContent`、`CardFooter`、`GlassCard`
**主要依赖**：`@/lib/utils`（`cn`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `GlassCardProps` | card.tsx:3 | `isPressable`（渲染为 `<button>`）、`onPress`（点击回调）、`shadow`（`none/sm/md/lg`，默认 `none`） |
| `GlassCard` | card.tsx:14 | 毛玻璃卡（`lg-material rounded-xl border`）；`isPressable=true` 时输出 `<button>` 并带 hover 抬升缩放动效，否则输出 `<div>`。**hover 位移加 `lg:` 前缀**（`lg:hover:-translate-y-1 lg:hover:scale-[1.02] lg:hover:shadow-lg`）—— 触屏上 hover 会「粘住」（点过就一直保持抬起姿态），看上去像被按住不放 |
| `CardProps` | card.tsx:58 | 仅 `shadow` + 原生 div attrs |
| `Card` | card.tsx:62 | 静态毛玻璃卡（无 hover 位移动效） |
| `CardHeader` | card.tsx:79 | 头部容器 `p-6 space-y-1.5` |
| `CardTitle` | card.tsx:91 | `<h3>` 标题，`text-lg font-semibold` |
| `CardDescription` | card.tsx:109 | `<p>` 描述，`text-sm text-muted` |
| `CardContent` | card.tsx:121 | 内容区 `p-6 pt-0` |
| `CardFooter` | card.tsx:133 | 页脚 `flex items-center p-6 pt-0` |

## `src/components/ui/checkbox.tsx`
**职责**：自绘复选框（原生 input `sr-only` + 视觉 span），两套 API：`GlassCheckbox` 与 `Checkbox`。
**导出**：`Checkbox`、`GlassCheckbox`
**主要依赖**：`@/lib/utils`（`cn`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `GlassCheckboxProps` | checkbox.tsx:3 | 原生 input attrs（省略 `checked/onChange`）+ `isSelected`（选中态）、`onValueChange(selected)`、`onChange()`（无参，先于 onValueChange 触发） |
| `GlassCheckbox` | checkbox.tsx:10 | 选中时主色底 + 内联 SVG 勾（checkbox.tsx:41-49）；`children` 作为 label 文本 |
| `CheckboxProps` | checkbox.tsx:57 | `checked`、`onCheckedChange(checked)` |
| `Checkbox` | checkbox.tsx:63 | 视觉与 GlassCheckbox 相同，仅回调 API 不同 |

**备注**：两者都是受控组件（不传状态则始终未选中）；视觉方块固定 18x18。

## `src/components/ui/confirm-dialog.tsx`
**职责**：以 Promise 形式替代 `window.confirm` 的编程式确认弹窗（Host + 触发函数），另含开发者警告弹窗。
**导出**：`confirmDialog`、`ConfirmDialogHost`、`DevWarningDialog`
**主要依赖**：`@/components/ui/glass`（`GlassAlertDialog`、`GlassButton`、`GlassModal`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `ConfirmTone` / `ConfirmOptions` | confirm-dialog.tsx:4 / 6 | `tone`：`primary/danger/warning`；选项含 `title`、`body`、`confirmText`（默认 "Confirm"）、`cancelText`（默认 "Cancel"） |
| `externalHandler` | confirm-dialog.tsx:14 | 模块级 handler 槽，Host 挂载时注入 |
| `confirmDialog` | confirm-dialog.tsx:17 | 任意位置调用，返回 `Promise<boolean>`；未挂载 Host 时静默 resolve(false) |
| `ConfirmDialogHost` | confirm-dialog.tsx:22 | 单例宿主：注册 handler（confirm-dialog.tsx:39-44）、渲染 `GlassModal` 复合结构；`tone` 为 danger 时确认键变 danger 变体（confirm-dialog.tsx:54） |
| `DevWarningDialog` | confirm-dialog.tsx:94 | 受控警告框（`isOpen/onOpenChange/onConfirm/title/body/confirmText/cancelText`），基于 `GlassAlertDialog` |

**备注**：必须在应用树中挂载一次 `ConfirmDialogHost`，否则 `confirmDialog()` 恒返回 `false`。

## `src/components/ui/elapsed-time.tsx`
**职责**：平滑递增的时长显示（`h:mm:ss`）。在后端快照（每 5 秒）之间按真实流逝时间推进，并按位播放滚动/淡入动画，避免数字整秒硬跳与快照回溯抖动。
**导出**：`ElapsedTime`、`ElapsedTimeProps`
**主要依赖**：`react`（`useEffect`/`useRef`/`useState`）、`@/lib/utils`（`cn`）；样式类 `.elapsed-digit` / `.elapsed-sep`（定义在 `src/styles/globals.css`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `ElapsedTimeProps` | elapsed-time.tsx:6 | `totalSeconds`（权威总秒数：已累计 + 当前会话）、`running`（为 true 时按真实流逝时间平滑推进）、`className` |
| `TimeParts` / `toParts` | elapsed-time.tsx:15 / :22 | 把整秒拆成 `hours`/`minutes`（两位）/`tens`/`ones` 四个字符串位 |
| `ElapsedTime` | elapsed-time.tsx:48 | `rAF` 循环按 `Date.now()` 推算秒数，**仅在跨越整秒时**更新 state（避免每帧重渲染）；`totalSeconds`/`running` 变化时以已展示秒数为下限重新锚定，保证数字只前进不回退；`sr-only` 文本提供完整时可读值，视觉部分 `aria-hidden` |

**备注**：`prefers-reduced-motion` 下无位动画，仅逐秒切换。被 `src/components/game-action-panel.tsx` 的累计游戏时长徽章使用。

## `src/components/ui/empty-state.tsx`
**职责**：空状态占位（图标 + 标题 + 描述 + 操作按钮），内置不依赖外部库的用户图标 SVG。
**导出**：`EmptyState`、`EmptyStateUserIcon`
**主要依赖**：`clsx`

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `EmptyStateProps` | empty-state.tsx:3 | `icon`、`title`（必填）、`description`、`action`（按钮节点）、`minHeight`（默认 `200`）、`className` |
| `EmptyState` | empty-state.tsx:14 | 垂直居中容器；图标固定渲染 56px、40% 透明、hover 放大（empty-state.tsx:31） |
| `EmptyStateUserIcon` | empty-state.tsx:47 | 24x24 用户轮廓 SVG，接受全部 `SVGProps`；被 `error-boundary.tsx`、`global-error-fallback.tsx` 复用 |

## `src/components/ui/error-boundary.tsx`
**职责**：类组件错误边界，捕获子树未捕获异常，写入崩溃日志并展示可重置的兜底 UI。
**导出**：`ErrorBoundary`
**主要依赖**：`react`（Component）、`react-i18next`（默认兜底文案）、`@/components/ui/glass`（`GlassButton`）、`./empty-state`（`EmptyStateUserIcon`）、`@/utils/crashReporting`（`reportCrash`）、`@/i18n`

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `ErrorFallbackRenderer` | error-boundary.tsx:8 | `(error, reset) => ReactNode`，`fallback` 支持节点或渲染函数 |
| `ErrorBoundaryProps` | error-boundary.tsx:10 | `children`、`fallback`（节点/函数）、`onError(error, info)` |
| `ErrorBoundary` | error-boundary.tsx:25 | `getDerivedStateFromError` 置错；`componentDidCatch` 调 `reportCrash({source:"react", fatal:true, stack: error.stack + componentStack})` 并转发 `onError`；`reset` 清除错误态 |
| `DefaultErrorFallback` | error-boundary.tsx:66 | 内部未导出：60vh 居中错误页 + 错误消息 + Reload 按钮调用 `onReset` |

**备注**：`Provider` 传入渲染函数 `(error) => <GlobalErrorFallback error={error} />`，因此根级错误展示完整诊断面板；默认兜底仅在单独使用 `ErrorBoundary` 时出现。

## `src/components/ui/game-badge.tsx`
**职责**：游戏标识徽标 + 账号副标题行——区分账户/角色属于《明日方舟：终末地》还是《明日方舟》。
账户页、账户切换弹窗、抽卡/签到/区域/帝江号页、仪表盘、侧边栏当前账号、标签页默认角色、
签到卡片设置、以及 **7 个可多账号切换的卡片**（account-info / account-progress / achievement /
character-list / domain-info / spaceship / attendance-settings-modal）都复用它。

> ⚠️ **规则：任何列出或选择多个账号的位置，都必须显示游戏标识。**
> 两个游戏的官服角色 `serverId` 都是 `1`、服务器名都叫「官服」，只写「官服 · Lv.60」
> 无法分辨是哪条记录属于哪个游戏。漏显示比多显示危险得多，因此 `AccountNameLine`
> **不提供关闭开关**。
>
> **位置约定：徽标紧跟名字之后、与名字垂直居中，不推到行尾。**
> 原因有二：① 行尾常有选中勾 / ACTIVE 标示，`ml-auto` 会把徽标挤到它们旁边
> （实测截图里就挤在一起了）；② 徽标若与名字分处两行，视觉上会"掉下去"、
> 和名字对不齐。因此徽标**始终与名字同排**，出现方式统一为
> `<p><AccountNameLine game={...}>{nickname}</AccountNameLine></p>`，
> 「服务器 · 等级」自成一行且**不含游戏信息**。

**导出**：`GAME_META`、`normalizeGameId`、**`AccountNameLine`**、`GameBadge`
**主要依赖**：`react-i18next`（`useTranslation`，文案走 `game.*` 命名空间）、`clsx`、`@/utils/accountService` 的 `GameId` 类型

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `GAME_META` | game-badge.tsx:14 | `Record<GameId, {icon, labelKey, shortKey}>`：图标复用 `public/games/*.png`（与左侧游戏切换栏同一份资源），文案键为 `game.endfield` / `game.endfield_short` / `game.arknights` / `game.arknights_short`。**中文文案约定**：终末地短名用 `终末地`（全称 `明日方舟：终末地` 太长，徽标放不下）；**明日方舟短名用全称 `明日方舟`**，不用缩写 `方舟` —— 徽标是同屏唯一能区分两作的凭据，缩写会让不熟悉的用户看不懂 |
| `normalizeGameId(game?)` | game-badge.tsx:32 | 任意字符串 → `GameId`；`"arknights"` 之外一律按 `endfield`（覆盖后端返回 `undefined` 的老缓存） |
| **`AccountNameLine`** | game-badge.tsx:45 | props：`game?`、`children`（账号名）、`className`。`inline-flex max-w-full` 渲染「名字 + 紧跟其后的游戏徽标」，`items-center` 保证徽标与文字垂直居中。内层名字带 **`min-w-0 truncate`**（flex item 默认 `min-width:auto`，漏了就截断失效、长昵称会把按钮顶出 `max-w-48`），徽标 `shrink-0`。**直接放在 `<p>` / `<div>` 里即可**，不需要外层再写 flex |
| `GameBadge` | game-badge.tsx:80 | props：`game?`、`variant`（`icon` 只有图标 / `short` 图标+短名 / `full` 图标+完整游戏名，默认 `short`）、`size`（`sm`/`md`）、`className`（追加在末尾）。`title` 恒为完整游戏名，便于悬停查看。注：明日方舟的 `short` 与 `full` 目前文案相同（都用「明日方舟」），终末地仍是「终末地 / 明日方舟：终末地」 |

**备注**：
- 图标是 `<img>` 而非内联 SVG：`public/games/*.png` 已按官方启动器的超椭圆切好 alpha，`rounded-[5px]` 只做轻微收敛。
- 项目约定「持久化图标标识而非字面量」——这里存的是 `game` id（`endfield`/`arknights`），图标路径与文案都由 `GAME_META` 查表得出，没有把 emoji 或路径写进配置。
- 游戏文案不放硬编码中文：`game.*` 命名空间在 `src/locales/{zh,en}/translation.json` 各有一份。
- **标准用法**（账号列表项、角色下拉、侧边栏、卡片组统一此形状）：
  ```tsx
  <p className="text-sm font-medium">
    <AccountNameLine game={acc.game}>{acc.nickname}</AccountNameLine>
  </p>
  <p className="text-xs text-muted truncate">
    {resolveServerLabel(acc.server, i18n.language)} · Lv.{acc.level}
  </p>
  ```
  行尾若还有选中勾 / ACTIVE 标示，让它留在**父级 flex 的末尾**（配 `ml-auto shrink-0`），不要和徽标抢位置。
- **折叠态的账号按钮**（抽卡页 / 区域页 / 帝江号页的角色切换按钮）同样用 `AccountNameLine` 包裹昵称。

## `src/components/ui/global-alert.tsx`
**职责**：全局顶部浮层提示（toast 式 Alert），模块级发布/订阅，可在任意模块直接调用。
**导出**：`pushGlobalAlert`、`GlobalAlertHost`
**主要依赖**：`@/components/ui/glass`（`GlassAlert`）、`react`（useEffect/useState）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `GlobalAlertTone` / `GlobalAlertState` | global-alert.tsx:4 / 6 | tone：`success/danger/warning/default`；state 含自增 `id`、`message`、`duration` |
| `listeners` | global-alert.tsx:14 | 模块级 `Set` 订阅表 |
| `pushGlobalAlert` | global-alert.tsx:17 | `(tone, message, duration=3000)`，向所有 Host 广播 |
| `GlobalAlertHost` | global-alert.tsx:32 | 根布局挂载；按 `duration` 定时清除（带 id 校验避免旧定时器误清新消息，:38-40）；渲染为顶部居中固定浮层 `z-50` + `animate-slide-down` |

**备注**：同屏只显示最后一条 alert（新覆盖旧）；`z-50` 低于 modal 的 `z-[100]`，弹窗打开时提示会被遮挡。

## `src/components/ui/global-error-fallback.tsx`
**职责**：应用根级 ErrorBoundary 的整页兜底（全屏错误页 + 可能原因/建议 + 复制/导出/打开日志/重载/退出）。
**导出**：`GlobalErrorFallback`
**主要依赖**：`react`（useMemo）、`react-i18next`、`@tauri-apps/api/core`（`invoke("app_quit")`）、`@/components/crash-report-host`（`CrashDetails`/`CrashActionBar`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `GlobalErrorFallback` | global-error-fallback.tsx:11 | props：`error: Error`；用 `CrashReport` 包装后渲染 `CrashDetails` 与 `CrashActionBar`（primary=重新加载、危险按钮=退出应用） |

**备注**：导出诊断日志与打开日志目录由 `CrashActionBar` 统一实现；该组件位于 `Provider` 的 ErrorBoundary 外层兜底中，因此不依赖 `GlobalAlertHost`。

## `src/components/crash-report-host.tsx`
**职责**：全局崩溃/API 熔断提示宿主（约 356 行）。订阅 `crashReporting` 的当前报告，在应用内弹出阻塞/非阻塞 Modal，展示错误摘要、可能原因、建议、技术详情，并提供复制、导出诊断日志、打开日志目录、重试/重载/退出操作。
**导出**：`CrashDetails`、`CrashActionBar`、`CrashReportHost`。私有：`useCrashReportState`。
**主要依赖**：`react`、`react-i18next`、`react-router-dom`（`useNavigate`）、`@tauri-apps/api/core`（`reset_api_health`/`app_quit`）、`morphicons/react` + `lucide` 图标（含 `UserRound`）、`@/components/ui/glass`（`GlassAlert`/`GlassButton`）、`@/components/ui/modal`（`GlassModalCompound`）、`@/utils/diagnostics`、`@/utils/crashReporting`

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `useCrashReportState`（私有） | :25 | 订阅崩溃报告并在挂载时 `loadPendingCrashReports()` |
| `CrashDetails` | :45 | 图标 + 摘要 + 时间 + 时钟偏差警示 + 数美设备指纹警示（`api.kind === "device_fingerprint"` 时用 `crash.api_fingerprint_body`）+ `diagnoseCrash` 的「可能原因/建议处理」+ 折叠技术详情（message/detail/stack/API health） |
| `CrashActionBar` | :129 | 复制报告、导出 zip 并 `revealItemInDir`、打开日志目录、可选关闭/退出、主操作按钮；底部内联状态文案 |
| `CrashReportHost` | :253 | 读取当前报告并渲染 `GlassModal`（`z-[150]`）；`fatal` 报告禁止背景关闭/Escape；API 报告额外提供「前往账户页」按钮（`useNavigate` 跳 `/account`），主按钮先 `reset_api_health` 再重载；关闭时确认崩溃报告路径 |

**备注**：挂载于 `src/provider.tsx` 的 `ErrorBoundary` 内。API 熔断报告（`source:"api"`）现为**非致命**：先调用 `startupProgress.abortStartup` 收起 Splash 让用户可继续进入应用，账户由 `accountAvailability` 标记为不可用（账户页展示「账号不可用 / 重新登录」），弹窗可关闭；修复后点「已修复，重试」清除后端 `BLOCKED` 状态并重载。数美设备指纹失败时提示重启电脑并同步时区。i18n 键前缀 `crash.*`（新增 `api_fingerprint_body`、`cause_fingerprint`、`suggestion_fingerprint`、`action_go_account`）。

## `src/components/ui/input-otp.tsx`
**职责**：OTP 验证码输入——隐藏真实 input 承担键盘与粘贴，可视格子从 Context 读取字符。
**导出**：`InputOTP`、`GlassInputOTP`（别名，均带 `.Group/.Slot/.Separator` 子件）
**主要依赖**：`react`（createContext/useContext/useRef）、`@/lib/utils`（`cn`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `GlassInputOTPProps` | input-otp.tsx:4 | `value`、`onChange(value)`、`onComplete(value)`（达到 maxLength 时触发）、`maxLength`（默认 6）、`isInvalid`（格子红边）、`aria-describedby`、`className`、`children` |
| `OTPCtx` | input-otp.tsx:15 | 向 Slot 传递 `{ value, isInvalid }` |
| `InputOTP` | input-otp.tsx:20 | 隐藏 input（`inputMode="numeric"` `autoComplete="one-time-code"`，:37-50），输入过滤为 `[0-9A-Za-z]`；点击容器聚焦（:35） |
| `InputOTP.Group` | input-otp.tsx:56 | 格子横排容器（`flex gap-2`） |
| `InputOTP.Slot` | input-otp.tsx:66 | 单格：props `index`、`className`；渲染 `value[index]`，`isInvalid` 时 danger 边框；固定 36x44 |
| `InputOTP.Separator` | input-otp.tsx:89 | "—" 分隔符 |
| `GlassInputOTP` | input-otp.tsx:99 | 同一函数的别名并重复挂载三个子件 |

**备注**：`InputOTP` 与 `GlassInputOTP` 行为完全一致。

## `src/components/ui/input.tsx`
**职责**：文本输入框，含增强版 `GlassInput`（尺寸/状态/前后插槽）与精简版 `Input`。
**导出**：`Input`、`GlassInput`
**主要依赖**：`react`（forwardRef）、`@/lib/utils`（`cn`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `GlassInputProps` | input.tsx:4 | `variant`（声明但未用于样式）、`size`（**窄屏 sm h-9 / md h-10 / lg h-11，桌面 sm h-8 / md h-9 / lg h-11**，默认 `md`）、`isDisabled`、`isInvalid`（danger 边框）、`isClearable`（声明但未实现）、`startContent`/`endContent`（绝对定位插槽，`pointer-events-none`）、`onValueChange(value)` |
| `GlassInput` | input.tsx:16 | 有插槽时外包 `relative` 容器并加 `pl-9/pr-9`；同时触发原生 `onChange` 与 `onValueChange`。**hover 提亮加 `lg:` 前缀**（`lg:hover:brightness-[1.03]`）—— 触屏上 hover 会「粘住」，输入框会一直保持提亮态，看起来像处于激活状态 |
| `InputProps` / `Input` | input.tsx:78 / 81 | 原生 input 直通版，`type` 默认 `text`，固定 `h-9 rounded-xl` |

**备注**：`variant` 与 `isClearable` 目前是死 props（未参与渲染逻辑）。

## `src/components/ui/kbd.tsx`
**职责**：键盘按键标签 `<kbd>`，提供键名到符号的缩写映射。
**导出**：`Kbd`、`GlassKbd`（别名，带 `.Abbr/.Content` 子件）
**主要依赖**：`@/lib/utils`（`cn`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `GlassKbdProps` | kbd.tsx:3 | 继承 `HTMLAttributes<HTMLElement>` |
| `KEY_SYMBOLS` | kbd.tsx:5 | 键名映射：command→⌘、control→⌃、option→⌥、shift→⇧、enter→↵、backspace→⌫、space→␣、up/down/left/right→箭头 |
| `Kbd` | kbd.tsx:19 | `<kbd>` 样式容器（10px 字号、边框底色） |
| `Kbd.Abbr` | kbd.tsx:34 | props：`keyValue`、`className`；`title` 保留原始键名，显示符号（无映射则原样显示） |
| `Kbd.Content` | kbd.tsx:45 | 纯文本包裹 span |

## `src/components/ui/label.tsx`
**职责**：表单标签 `<label>` 的统一样式。
**导出**：`Label`、`GlassLabel`
**主要依赖**：`@/lib/utils`（`cn`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `GlassLabelProps` | label.tsx:3 | 继承 `LabelHTMLAttributes<HTMLLabelElement>` |
| `Label` | label.tsx:5 | `text-sm font-medium text-foreground`；`GlassLabel`（:13）为别名 |

## `src/components/ui/link.tsx`
**职责**：链接 `<a>` 的基础样式（hover 变主色并轻微上浮）。
**导出**：`Link`、`GlassLink`
**主要依赖**：`@/lib/utils`（`cn`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `GlassLinkProps` | link.tsx:3 | 继承 `AnchorHTMLAttributes<HTMLAnchorElement>` |
| `Link` | link.tsx:5 | `inline-flex` + `hover:text-primary hover:-translate-y-0.5`；`GlassLink`（:21）为别名 |

## `src/components/ui/loading-block.tsx`
**职责**：三种加载占位——居中圆环大块、行内小 spinner、多行骨架列表。
**导出**：`LoadingBlock`、`LoadingInline`、`SkeletonList`
**主要依赖**：`@/components/ui/glass`（`GlassCard`、`GlassProgressCircle`、`GlassSpinner`）、`clsx`

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `LoadingBlockProps` / `LoadingBlock` | loading-block.tsx:4 / 13 | `label`（环下方文案）、`minHeight`（默认 200）、`className`；`role="status"`，内含不定量圆环（GlassProgressCircle `isIndeterminate` lg） |
| `LoadingInline` | loading-block.tsx:39 | `label?`；sm 号 `current` 色 spinner + 文案，用于按钮/小区域 |
| `SkeletonListProps` / `SkeletonList` | loading-block.tsx:49 / 58 | `count`（行数）、`rowHeight`（默认 80）、`gap`（默认 5，注入 `rowGap`）、`className`；每行为 GlassCard + 头像圆 + 两行文字条 + 两个按钮条的脉冲占位，`aria-hidden` |

## `src/components/ui/modal.tsx`
**职责**：模态框全家桶——普通 `GlassModal` 与确认用 `GlassAlertDialog`，均为 Portal + 复合（compound）API。
**导出**：`GlassModal`、`GlassModalCompound`、`GlassAlertDialog`、`GlassAlertDialogCompound`、类型 `GlassModalProps`、`GlassAlertDialogProps`
**主要依赖**：`react`（createContext/forwardRef/useContext/useEffect）、`react-dom`（`createPortal`）、`@/lib/utils`（`cn`）、**`@/hooks/useMediaQuery`（`useIsBelowSm`）**

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `ModalProps` | modal.tsx:21 | `isOpen`、`onOpenChange(open)`、`children` |
| `ModalBackdropProps` | modal.tsx:27 | `isDismissable`（默认 true）、`variant`（声明但未被消费）、`className` |
| `ModalContainerProps` | modal.tsx:34 | `size`（`xs/sm/md/lg/xl/2xl/full`）、`placement`（`center/top/bottom`）、`scroll`（`inside/outside`，当前未参与渲染） |
| `CONTAINER_SIZES` | modal.tsx:44 | size→max-width：xs 360 / sm 400 / md 560 / lg 720 / xl 1100 / 2xl 1000 / full `calc(100vw-2rem)` |
| `GlassModal` | modal.tsx:54 | 打开时挂 Esc 关闭 + 锁定 body 滚动，Portal 到 body 并提供 `close` Context；关闭时不渲染任何节点 |
| `Backdrop` | modal.tsx:83 | 全屏遮罩 `lg-scrim z-[100]`（黑 35% + 轻模糊），**入场用 `lg-backdrop-in`（渐显背景色，不是 opacity 淡入）**——它是 `Dialog` 的父元素，用淡入会让内部玻璃在入场期间发虚；`isDismissable` 时 mousedown 点击自身关闭。**窄屏（`useIsBelowSm`）改为 `items-end` 底部对齐**（底部抽屉贴底） |
| `Container` | modal.tsx:94 | 定位与宽度容器，`placement` 决定上下对齐。**窄屏改为底部抽屉容器**（`px-0 pt-8` + `items-end justify-center`），不再套 `CONTAINER_SIZES` 的 max-width |
| `Dialog` | modal.tsx:123 | `role="dialog" aria-modal="true"`，`lg-float-in lg-regular rounded-2xl`（入场：`translateY(24px)+scale(0.96)` → 1，阴影同步扩散，slow 档）。**窄屏改用 `.mobile-sheet` 类**（顶部两角圆角、贴底、内部纵向滚动），不再 `rounded-2xl` |
| `Header` / `Heading` / `Body` / `Footer` | modal.tsx:130 / 134 / 138 / 149 | 结构分区；`Heading` 为 `h2 text-lg`；`Body` 是 forwardRef（displayName `GlassModalBody`）默认 `overflow-y-auto` 并支持 `onScroll` |
| `CloseTrigger` | modal.tsx:153 | 右上角 x 按钮，读 Context 关闭 |
| `GlassModalWithSub`（即 `GlassModalCompound`） | modal.tsx:174 / 194 | 挂载 8 个子件：`Backdrop/Container/Dialog/Header/Heading/Body/Footer/CloseTrigger` |
| `AlertDialogProps` / `GlassAlertDialog` | modal.tsx:201 / 209 | 与 GlassModal 同构（Esc + 锁滚动 + Portal） |
| `AlertDialogBackdrop` / `AlertDialogContainer` / `AlertDialogDialog` | modal.tsx:245 / 259 / 263 | 遮罩（不可点击关闭，入场同样用 `lg-backdrop-in`）、限宽 400px 容器、`role="alertdialog"` 面板。**窄屏：遮罩 `items-end` 底部对齐、面板改用 `.mobile-sheet`（贴底、顶部两角圆角）** |
| `ICON_TONES` / `AlertDialogIcon` | modal.tsx:266 / 274 | 圆形图标底色（success/warning/danger/info/default），`status` 默认 `info`，内嵌感叹号 SVG |
| `AlertDialogHeader` / `Heading` / `Body` / `Footer` / `CloseTrigger` | modal.tsx:285 / 289 / 293 / 297 / 301 | 结构件；`CloseTrigger` 为绝对定位右上 x。**`AlertDialogFooter` 窄屏改纵向铺满**（`flex-col-reverse [&>*]:w-full`）—— 确认弹窗在手机上尤其需要贴底，拇指够得到且正文不被居中布局挤成一小块 |
| `GlassAlertDialogWithSub`（即 `GlassAlertDialogCompound`） | modal.tsx:322 / 344 | 挂载 9 个子件（比 Modal 多一个 `Icon`） |

**窄屏（< 640px）行为**：居中卡片改**底部抽屉**。手机上屏幕是竖的，一个居中的大卡片上下都要留白，实际可用高度被压到 40% 左右，键盘一弹就几乎看不见内容；底部抽屉从下往上展开，正文贴着拇指、顶部留给标题，键盘弹出时正文仍然可见 —— 这是 iOS/Android 系统自己所有表单弹层采用的形态。判定用 `useIsBelowSm()`（`@/hooks/useMediaQuery`）。

**备注**：`Container` 接收 `scroll` prop 但实现未使用；`Backdrop` 声明了 `variant` 却不消费（`confirm-dialog.tsx:61` 传 `variant="blur"` 无效）；`xl`(1100px) 比 `2xl`(1000px) 更宽，尺寸序列不单调。

## `src/components/ui/number-field.tsx`
**职责**：数字步进器（减号 / 数字输入 / 加号），通过 Context 共享取值与上下限。
**导出**：`NumberField`、`GlassNumberField`（别名，均带 `.Group/.DecrementButton/.IncrementButton/.Input`）
**主要依赖**：`react`（createContext/useContext）、`@/lib/utils`、`./input`（`GlassInput`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `GlassNumberFieldProps` | number-field.tsx:5 | `value`（默认 0）、`onChange(value)`、`minValue`、`maxValue`、`aria-label`、`className`、`children` |
| `NumberFieldCtx` | number-field.tsx:15 | 传递 `{ value, min, max, onChange }` |
| `NumberField` | number-field.tsx:27 | 根容器 `role="group"`，`onChange` 缺省为空函数 |
| `NumberField.Group` | number-field.tsx:56 | 横排分组容器（与根重复一层相同样式） |
| `NumberField.DecrementButton` | number-field.tsx:70 | 减一；`value <= min` 时禁用（:78）；9x9 方钮内嵌减号 SVG |
| `NumberField.IncrementButton` | number-field.tsx:106 | 加一；`value >= max` 时禁用（:114） |
| `NumberField.Input` | number-field.tsx:142 | 基于 `GlassInput type="number"` 居中显示；NaN 回填 0（:153） |

**备注**：步长固定 1，无 `step` prop；输入非法值被归一为 0 而非保留空串。

## `src/components/ui/page-header.tsx`
**职责**：页面级页头（大标题 + 描述 + 右侧操作区），支持锚点 id 供站内搜索跳转。
**导出**：`PageHeader`
**主要依赖**：`clsx`

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `PageHeaderProps` | page-header.tsx:3 | `title`（必填）、`description`、`actions`（右上按钮组）、`id`（锚点）、`className` |
| `PageHeader` | page-header.tsx:16 | `<header id>`；标题 `text-xl sm:text-2xl lg:text-3xl font-bold`（手机上 2xl 已占掉一行，再大就挤掉副标题）；窄屏纵向、桌面横向两端对齐（`flex-col sm:flex-row`）。**操作区窄屏改为整行横向滚动**（`max-w-full overflow-x-auto`）—— 多个按钮横排必然溢出，换行又会把标题挤下去 |

## `src/components/ui/progress.tsx`
**职责**：进度展示两件套——环形 `ProgressCircle`（含不定量加载态）与线性 `Meter`，均为 Context 驱动的复合组件。
**导出**：`ProgressCircle`、`Meter`、`GlassProgressCircle`（别名）、`GlassMeter`（别名）
**主要依赖**：`react`（createContext/useContext）、`@/lib/utils`（`cn`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `ProgressCtx` | progress.tsx:21 | 传递 `{ size, strokeWidth, value, isIndeterminate }` |
| `ProgressCircle` | progress.tsx:28 | 根组件。props：`isIndeterminate`（默认 false，动画旋转）、`size`（`sm 24 / md 32 / lg 40` 或数字，默认 `md`）、`value`（0-100 被 clamp）、`aria-label`、`className`；线宽自动 `max(2, round(px/10))`（:44）；根节点带 `text-primary`，弧线继承其 `currentColor`（调用方传 `text-*` 即可换色）；输出 `role="progressbar"`，svg 整体 `-rotate-90` |
| `ProgressCircle.Track` | progress.tsx:74 | `<g>` 分组包裹 |
| `ProgressCircle.TrackCircle` | progress.tsx:84 | 底环（`text-separator`），半径 `(size-strokeWidth)/2` |
| `ProgressCircle.FillCircle` | progress.tsx:100 | 进度弧（`text-current`，继承根节点色），`strokeDashoffset` 按 value 计算；不定量时固定 75% 弧长 + `animate-spin`（:104, :120） |
| `GlassProgressCircle` | progress.tsx:138 | `ProgressCircle` 别名（`loading-block.tsx` 使用） |
| `MeterCtx` / `Meter` | progress.tsx:142 / 144 | 线性进度根：props `value`（clamp 0-100）、`aria-label`、`className`；`role="meter"` |
| `Meter.Output` | progress.tsx:170 | 百分比文本，默认 `sr-only` |
| `Meter.Track` | progress.tsx:177 | `h-2` 圆角轨道 |
| `Meter.Fill` | progress.tsx:191 | 主色填充，宽度 `value%`，500ms 过渡 |
| `GlassMeter` | progress.tsx:205 | `Meter` 别名 |

**备注**：圆环与进度条共用 `value` 语义（0-100），`isIndeterminate` 时 `aria-valuenow` 置空。环的描边一律走原色：根节点默认 `text-primary`，调用点统一传 `text-primary`；按 `globals.css` 的状态色约定，`--primary-text` 这类「文字版」颜色只用于文字，描边/边框/背景保持原色。`FillCircle` 改用 `text-current` 后，调用方在根节点上传的 `text-*` 才会真正生效（此前弧线写死 `text-primary-text`，调用点的换色类全部无效）。

## `src/components/ui/section-card.tsx`
**职责**：设置/分区卡片——标题 + 描述 + 操作区 + 内容区的标准化外壳。
**导出**：`SectionCard`
**主要依赖**：`@/components/ui/glass`（`GlassCard`）、`clsx`

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `SectionCardProps` | section-card.tsx:4 | `id`（锚点）、`title`、`description`、`actions`（右侧按钮）、`padded`（默认 `true` 是否内边距）、`flush`（移除内边距用于自定义布局）、`className`、`children`（必填） |
| `SectionCard` | section-card.tsx:17 | 基于 `GlassCard`，hover 时 `shadow-md + scale 1.01`（**加 `lg:` 前缀** —— 触屏上 hover 会「粘住」，放大的卡片看起来像被按住了）；有 title/actions 才渲染头行。**窄屏：标题区纵向堆叠**（`flex-col sm:flex-row`）—— 标题长时不会把操作按钮挤出卡片；头行/内容区内边距收紧（`px-4 pt-4 pb-2 sm:px-6 sm:pt-6` / `p-4 sm:p-6`） |

**备注**：`padded` 与 `flush` 同时为 true 时以 `flush` 优先（内容 `p-0`，头行仍保留 padding）。

## `src/components/ui/select.tsx`
**职责**：自定义下拉选择器（Portal 定位菜单），提供 `GlassSelect` 与薄封装 `Select`。
**导出**：`Select`、`GlassSelect`、类型 `GlassSelectOption`、`GlassSelectProps`
**主要依赖**：`react`（useEffect/useRef/useState）、`react-dom`（`createPortal`）、`@/lib/utils`、`@/components/ui/app-icon`（`ChevronDownIcon`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `GlassSelectOption` | select.tsx:6 | `{ value, label }`。`label` 类型为 **`ReactNode`**（原为 `string`；字符串本身即合法 `ReactNode`，因此是向后兼容的类型放宽）。放标识时传 `<AccountNameLine game={...}>{nickname}</AccountNameLine>` |
| `GlassSelectProps` | select.tsx:18 | `value`（可 null）、`options`、`onChange(value)`、`className`、`placeholder`、`maxMenuHeight`（默认 288）、`highlightSelected`（默认 false，选中项加粗）、`size`（`"sm"` / `"md"`，默认 `md`）。`size` 只影响触发器高度与内边距：`md` 沿用全站标准 `h-10 sm:h-9 pl-3 pr-2.5`，`sm` 为 `h-8 pl-2.5 pr-2` —— 给工具栏里的紧凑筛选器用，避免整条栏被标准高度的控件撑高 |
| `GlassSelect` | select.tsx:28 | 触发按钮 + fixed 定位菜单（`z-[9999]`，按下拉框底部 `top = rect.bottom + 4`）；菜单宽度 `max(150, 触发器宽度)`。触发器文案用 `min-w-0 flex-1 text-left`（由 `label` 内部自行 `truncate`）。**窄屏**：触发器高度 40px（`h-10 sm:h-9`）、选项行最小 44px（`min-h-[44px] sm:min-h-0`）；打开后按实际尺寸把菜单**夹进视口**（宽度收到 `100vw - 16px`、位置靠边对齐、底部越界时改为向上弹出）—— 触发器在屏幕右侧时菜单会横向溢出（手机上尤其明显：打开后一半在屏幕外，选不到） |
| `SelectProps` / `Select` | select.tsx:179 / 190 | 薄封装：回调取 `onValueChange ?? onChange`；**两者都不传时直接返回 null（不渲染）** |

**备注**：打开状态下任意 document mousedown 或 window scroll（capture）都会关闭菜单（select.tsx:48-62）。菜单入场用 `animate-scale-in`（slow 档，`-8px + scale(0.9)`，origin 由该类内置为 top center），关闭先置 `closing` 播 `animate-fade-out`、280ms 后卸载（closeMenu，:37-45），收尾不再被切掉。

## `src/components/ui/settings-row.tsx`
**职责**：设置项行（左侧标题描述、右侧控件），及统一分隔线。
**导出**：`SettingsRow`、`SettingsDivider`
**主要依赖**：`clsx`

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `SettingsRowProps` | settings-row.tsx:3 | `id`（锚点）、`title`（必填）、`description`、`control`（必填，右侧控件）、`className` |
| `SettingsRow` | settings-row.tsx:16 | 移动端纵向、桌面两端对齐；左区 `flex-1`，右区 `shrink-0`。**窄屏控件整行靠左**（`w-full sm:w-auto sm:text-right`）—— 靠右的控件在窄屏上离拇指更远，且长控件会溢出 |
| `SettingsDivider` | settings-row.tsx:43 | `h-px bg-separator` 全宽线，`role="separator"` |

## `src/components/ui/skeleton.tsx`
**职责**：骨架屏占位块（脉冲动画）。
**导出**：`Skeleton`、`GlassSkeleton`
**主要依赖**：`@/lib/utils`（`cn`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `GlassSkeletonProps` | skeleton.tsx:3 | 继承 `HTMLAttributes<HTMLDivElement>`（自定宽高通过 `className`/`style`） |
| `Skeleton` | skeleton.tsx:5 | `aria-hidden` + `animate-pulse rounded-lg`；**仅当 className 不含 `bg-` 时才补默认 `bg-muted`**（:6, :12） |
| `GlassSkeleton` | skeleton.tsx:20 | 别名 |

## `src/components/ui/slider.tsx`
**职责**：基于 Radix 的滑块（轨道 + 范围 + 手柄），含内阴影玻璃质感样式。
**导出**：`Slider`
**主要依赖**：`@radix-ui/react-slider`（^1.4.7）、`@/lib/utils`（`cn`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `Slider` | slider.tsx:5 | forwardRef 直通 `SliderPrimitive.Root` 全部 props（`value`/`min`/`max`/`step`/`onValueChange` 等 Radix 原生 API）；Thumb 自动继承根的 `aria-label`（:21）；displayName 取自 Radix Root |

**备注**：无自定义 props，样式常量写死在 Track/Range/Thumb 上；轨道 `h-2.5`、手柄 `h-5 w-5` 白色（`bg-white`，深色主题下不再取近黑的 `--surface`）、根容器 `py-2.5`（视觉加粗并扩大垂直热区）。性能：轨道刻意不用 `lg-control` 而用 `lg-inset`（其 `::before` 带 `backdrop-filter`，拖动时填充区逐帧重算会掉帧），Range 为纯色无逐帧光晕；手柄加 `will-change-transform` 提升合成层，光晕挂在手柄上（只重绘一次）。`globals.css` 里 `.slider > span:has([role="slider"])` 对 Radix 手柄包裹层加 `contain: layout`，隔离其逐帧 `left` 变化导致的整页重排。Radix 1.6.1 手柄无 `data-state` 属性，不能用 `data-[state=dragging]` 做拖动态样式。`value` 是 Radix 的数组形式。

## `src/components/ui/spinner.tsx`
**职责**：SVG 环形加载指示器。
**导出**：`Spinner`、`GlassSpinner`
**主要依赖**：`@/lib/utils`（`cn`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `GlassSpinnerProps` | spinner.tsx:3 | `size`（`sm 16 / md 24 / lg 32` 或数字，默认 `sm`）、`color`（`current/default/primary`，默认 `current`）、`className` |
| `colorMap` | spinner.tsx:9 | color → text 类映射；`primary` 取原色 `text-primary`（描边不套用「文字版」变体） |
| `RADIUS` / `CIRCUMFERENCE` | spinner.tsx:18 / :19 | viewBox 24 下的环参数（`r=10` 与周长），底圈与不定量弧共用 |
| `Spinner` | spinner.tsx:21 | `animate-spin` + 底圈 25% 透明；不定量弧同样是 `stroke(r=10, strokeWidth=4)` 并带 `strokeLinecap="round"`、`strokeDashoffset` 取 3/4 周长（:49-60），与 `GlassProgressCircle` 的不定量态同族；`aria-hidden` |
| `GlassSpinner` | spinner.tsx:65 | 别名（`GlassButton` 的 `isLoading` 使用） |

## `src/components/ui/status-badge.tsx`
**职责**：账户同步状态徽标——把状态枚举映射为语义色 Chip。
**导出**：`StatusBadge`、`SYNC_STATUS_META`、类型 `StatusTone`、`StatusConfig`
**主要依赖**：`@/components/ui/glass`（`GlassChip`）、`clsx`、`@/types`（`AccountSyncStatus`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `StatusTone` | status-badge.tsx:5 | `success/warning/danger/default` |
| `StatusConfig` | status-badge.tsx:7 | `{ tone, label, showLed? }` |
| `SYNC_STATUS_META` | status-badge.tsx:13 | `AccountSyncStatus` → 配置：`HYTOKEN_EXPIRED`→danger/"EXPIRED"、`FAILED`→warning/"SYNC FAILED"、`SYNCING`→default/"SYNCING" |
| `StatusBadge` | status-badge.tsx:27 | props：`config`（StatusConfig）、`className`；渲染 `GlassChip size="sm" variant="soft"`，强制 `font-bold tracking-wider text-[10px] h-5` |

**备注**：`StatusConfig.showLed` 字段本文件未消费（仅作元数据，供其他组件决定是否画状态灯）。

## `src/components/ui/status-dot.tsx`
**职责**：独立的状态圆点（账号卡片用），带可选 ping 动画与 glow 阴影。
**导出**：`StatusDot`、类型 `StatusDotTone`
**主要依赖**：`clsx`

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `StatusDotTone` | status-dot.tsx:3 | `success/danger/warning/default` |
| `StatusDotProps` | status-dot.tsx:5 | `tone`（必填）、`ping`（默认 `false`）、`className` |
| `TONE_STYLES` | status-dot.tsx:11 | tone → `{ dot, ping, shadow }` 三组类名；default 无 ping/shadow |
| `StatusDot` | status-dot.tsx:41 | 固定 12x12 圆点 + 可选 `animate-ping opacity-20` 覆盖层 |

**备注**：与 `app-icon.tsx:41` 的 `StatusDot` 是两个不同实现（此处 props 为 `ping`，彼处为 `pulse` + `size`）。

## `src/components/ui/switch.tsx`
**职责**：开关组件三件套——复合式 `GlassSwitch`（Root+Control+Thumb 分离）与一体式 `Switch`/`SwitchThumb`，均基于 Radix。
**导出**：`Switch`、`SwitchThumb`、`GlassSwitch`
**主要依赖**：`@radix-ui/react-switch`（^1.3.7）、`@/lib/utils`（`cn`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `GlassSwitchProps` | switch.tsx:5 | Radix Root props（省略 `onCheckedChange`）+ `isSelected`、`onValueChange(selected)`、`isDisabled` |
| `GlassSwitch` | switch.tsx:14 | `disabled 或 isDisabled` 时禁用；**未传 children 时默认渲染裸 `SwitchPrimitive.Thumb`（无轨道样式）**（:37），正常用法是传入 `GlassSwitch.Control` 包 `GlassSwitch.Thumb` |
| `GlassSwitch.Control` | switch.tsx:42 | 轨道：`h-6 w-11` 圆角，`group-data-[state=checked]` 时变主色 |
| `GlassSwitch.Thumb` | switch.tsx:63 | 手柄：白色 20x20，checked 时 `translate-x-[22px]` |
| `SwitchThumb` | switch.tsx:77 | forwardRef 的 Radix Thumb，样式同上但用 `data-[state=checked]`（无 group 前缀） |
| `Switch` | switch.tsx:93 | forwardRef 一体式 Root：轨道样式直接写在 Root 上，children 缺省渲染 `SwitchThumb`（:105） |

**备注**：两套 API 选一即可——`GlassSwitch`（分体，需显式组合 Control/Thumb）或 `Switch`（一体，零子件可用）；`GlassSwitch` 不传 children 时回落到本项目的 `Thumb`（此前是 Radix 原生 `Thumb`，无样式也无过渡，即「库里的组件没动画」）。轨道底色走 `--lg-dur-base`(260ms) + `--lg-ease-standard`，滑块位移走 `--lg-dur-press`(340ms) + `--lg-ease-spring`（带惯性过冲，滑到位而非瞬移）。选中态不闪烁的另一个前提在 globals.css：`.lg-control::before` 的填充必须用 `background-color` 过渡——原先的 `background: none` 简写不可过渡，会在铺上 `bg-primary` 的同一帧整块消失。

**页面里自制的分段控件（同一套动效约定）**：区域信息切换（domain.tsx）、抽卡记录的分类选择与稀有度筛选（gacha-records.tsx）、仪表盘背景模式（layouts/dashboard.tsx）、标题栏「数据/游戏」（`.titlebar-mode-toggle`）都不是 Radix Switch，而是等宽分格 + 一个绝对定位的**滑动指示器**：指示器宽度 `calc((100% - 两侧内边距) / 项数)`、`transform: translateX(选中下标 * 100%)`、过渡 `transform var(--lg-dur-slow) var(--lg-ease-inertia)`。选中态由指示器承担，按钮本身只负责文字色——**不要再让每个按钮各自换底**（那是瞬间换底，不是惯性滑动），也不要在撑满宽度的按钮上加 `hover:scale-*`（必然溢出父容器圆角）。

⚠️ **指示器方案不分断点**：窄屏也用同一套滑动指示器，不要另起一套「按钮自己换底 + 指示器 `hidden lg:block`」。因为指示器宽度是「胶囊内容宽 ÷ 项数」，**各项必须等宽**（`flex-1 min-w-0`）指示器才对得齐——这一条与「按内容宽度排布」互斥，选了后者指示器就会错位。窄屏的唯一区别是胶囊自身的宽度与右边距（见 `pages_game_data.md` 抽卡页分类胶囊）。实测 411px 视口：3 项各 96.5px、指示器宽 96.5px、落在激活项上、`transition 0.42s`；桌面 1400px：3 项各 219.5px、指示器同宽——两端行为完全一致。

**⚠️ 指示器/拨杆的两条硬约束**：

1. **几何必须给出过冲余量**。宿主可以留 `overflow-hidden`（挡拨杆那个 `0 1px 4px` 外阴影溢出胶囊），但拨杆不能正好占满半格——标题栏原来用 `calc(50% - 2px)`，选中位右边缘刚好贴到 padding box 边界，inertia 的回弹整块被裁掉，看上去只剩匀速平移。现在改为容器 `p-[3px]` + 拨杆 `calc(50% - 3px)`，选中位右侧余 3px，容得下约 2.5px 的回弹。
2. **惯性曲线要够猛**：用 `--lg-ease-inertia`(1.4)，不要用 `--lg-ease-spring`(1.2)——后者只有约 4% 过冲，49px 的拨杆才弹 2px，肉眼等于没有。

**标题栏那个是特例（切模式时标题栏会被重建）**：`DashboardLayout` 的两个模式分支各渲染一份 `<CustomTitlebar />`，且它处于**不同的子节点索引**（游戏分支是第 3 个，数据分支前面多一个 `dashboard-veil` 是第 4 个），React 按位置协调时类型对不上，于是切模式会卸载重建整棵标题栏——新挂载的拨杆一开始就带 `is-game`，`transition` 永远没机会播放。所以拨杆用「挂载即播放」的 `animation`（`titlebar-knob-in-left/right`）兜住，`fill-mode` 取 `backwards` 而非 `both`：动画结束不占着 `transform`，将来若把标题栏改成常驻挂载，状态过渡照样能走 `transition`。**要彻底修这个重建问题，需要把 `<CustomTitlebar />` 提到两个分支之外（共同父级），属于主布局重构，尚未做。**

## `src/components/ui/table.tsx`
**职责**：语义化表格复合组件（容器 + table + 表头/行/单元格）。
**导出**：`Table`、`GlassTable`（别名，带 7 个子件）
**主要依赖**：`@/lib/utils`（`cn`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `GlassTableProps` | table.tsx:3 | 通用 `{ className?, children? }` |
| `Table` | table.tsx:8 | 外层滚动容器（`w-full overflow-x-auto scroll-touch`）。**窄屏保留横向滚动并让滚动条可见**（`[scrollbar-width:thin] sm:[scrollbar-width:none]` + `[&::-webkit-scrollbar]:h-6`）—— 表格天生是「多列并排」的信息结构，硬改成堆叠会破坏「同一行是同一条记录」的语义（开发者页的缓存图片表、字段表尤其如此） |
| `Table.ScrollContainer` | table.tsx:12 | 额外横向滚动容器 |
| `Table.Content` | table.tsx:16 | `<table>` 本体，支持 `aria-label`，`border-collapse text-sm` |
| `Table.Header` | table.tsx:32 | `<thead>` 并**自动包裹一层 `<tr>`**（:36），子件应直接写 `<Column>` |
| `Table.Column` | table.tsx:40 | `<th>`；`isRowHeader=true` 时 `scope="row"` 否则 `scope="col"`。**窄屏收紧内边距 + `whitespace-nowrap`**（`px-2 sm:px-4`）—— 换行会把表头撑成两行、表格高度暴涨；不换行则靠容器横向滚动 |
| `Table.Body` | table.tsx:51 | `<tbody>`，`divide-y divide-separator/60` |
| `Table.Row` | table.tsx:55 | `<tr>`，hover 背景 + 微缩放 |
| `Table.Cell` | table.tsx:59 | `<td>`，`px-2 sm:px-4 py-2 sm:py-2.5` |

**备注**：`Table.Header` 自带 `<tr>`，不要在其内部再写 `<tr>`。

## `src/components/ui/horizontal-scroll-proxy.tsx`
**职责**：把卡片网格的**横向滚动条**搬到 `<main>` 下方那条独立槽位里（`#dashboard-hscroll-slot`），让横条像纵向条一样常驻视口底边、独占一条布局空间。
**导出**：`HorizontalScrollProxy`（组件，默认导出同名）、`HorizontalScrollProxyProps`（interface）。
**主要依赖**：`react`（`useEffect`/`useRef`/`useState`）、`react-dom`（`createPortal`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `HorizontalScrollProxyProps` | horizontal-scroll-proxy.tsx:6-11 | `target: React.RefObject<HTMLElement \| null>` 被代理的横向滚动容器；`targetId?: string` 其 id（供 `aria-controls`） |
| `SLOT_ID`（私有常量） | horizontal-scroll-proxy.tsx:14 | `"dashboard-hscroll-slot"` —— 槽位由 `layouts/dashboard.tsx` 渲染 |
| `HorizontalScrollProxy()` | horizontal-scroll-proxy.tsx:30 | 组件主体，见下方细分 |
| ─ 槽位查找 effect | :40-56 | 挂载后 `getElementById`；找不到时用 `MutationObserver` 盯 `document.body`（路由懒加载下槽位可能晚一帧出现），拿到后 `disconnect` |
| ─ 双向同步 effect | :58-99 | `proxy.scrollLeft ←→ el.scrollLeft`，用 `syncing` ref 防止两个 scroll 事件互相回环；`ResizeObserver` 盯容器与内容层（卡片增删 / 拖到更右的列都会改 `scrollWidth`）+ `window resize` |
| ─ portal 渲染 | :103-125 | `createPortal` 到槽位；`data-ovs` 让原生细滚动条生效；内部 1px 占位块把容器高度定成「1px 内容 + 8px 滚动条」 |

**备注**：
- **为什么需要它**：网格容器高约 1400px，原生横条画在**它自己的底边**，必须先整页纵向滚到底才看得见 —— 等于没有。而 sticky 悬浮条会压住卡片、不占位置，与侧边纵向条（永远占着容器右下角一条边）不是一套观感。
- **为什么样式必然一致**：代理是标了 `data-ovs` 的**真原生滚动容器**，粗细 / 颜色 / 圆角全部来自 `globals.css` 里 `[data-ovs]` 那组规则（变量源 `--lg-scrollbar-size` / `--lg-scrollbar-thumb` / `--lg-scrollbar-radius`），不是另写一份皮；滚轮、拖滑块、点轨道翻页、触屏手势也都是浏览器原生实现。
- **槽位空态**：`globals.css` 的 `.dash-hscroll-slot:empty { height: 0 }` 保证别的页面（非仪表盘路由）不会凭空多出一条空白。
- **不渲染条件**：调用方在 `isNarrow`（Android 单列堆叠，无横向溢出）时不挂载本组件。

## `src/components/ui/toggle-group.tsx`
**职责**：分段切换组（单选/多选胶囊组），基于 Radix ToggleGroup。
**导出**：`ToggleGroup`、`ToggleGroupItem`
**主要依赖**：`@radix-ui/react-toggle-group`（^1.1.19）、`@/lib/utils`（`cn`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `ToggleGroup` | toggle-group.tsx:21 | forwardRef 直通 `ToggleGroupPrimitive.Root`（`type="single"/"multiple"`、`value`、`onValueChange` 等 Radix 原生 props）；**只做布局、不铺底色**——轨道材质由调用点给出（标题栏用 `.titlebar-mode-toggle`，其余用 `.lg-control` / `.lg-inset`），避免分段控件比旁边浮层更实 |
| `ToggleGroupItem` | toggle-group.tsx:34 | forwardRef 直通 `Item`；选中态不再铺 `bg-primary/20` 实色（选中指示由外部拨杆/胶囊承担），hover 走 `.lg-hoverable`；**圆角只由调用点给出（基类不写 `rounded-*`）**——基类曾带 `first:rounded-l-md` / `last:rounded-r-md`（10px），与调用点的 `rounded-full`（`calc(infinity * 1px)`）混用会触发 border-radius 重叠缩放，把具体值那一侧压成 0px，首/末项悬浮高亮块被渲染成直角并顶出胶囊 |

## `src/components/ui/tooltip.tsx`
**职责**：玻璃风格的悬浮提示（hover / 键盘聚焦触发，portal 到 `document.body` 的 `fixed` 浮层）。**替代原生 `title`** —— 系统画的黑色方块与应用玻璃语言无关，不能换行、不跟随主题，长文案尤其难看。
**导出**：`Tooltip`、`GlassTooltip`、`GlassTooltipProps`
**主要依赖**：`react`（Context/useRef/useState/useLayoutEffect/useMemo）、`react-dom`（`createPortal`）、`@/lib/utils`（`cn`）、**`@/hooks/useMediaQuery`（`useSupportsHover`）**

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `GlassTooltipProps` | tooltip.tsx:14 | 继承 `HTMLAttributes<HTMLSpanElement>`；`delay?`（默认 120ms，扫过不连闪）、`variant?`（见下） |
| `TooltipVariant` / `TOOLTIP_VARIANT` | tooltip.tsx:29 / :135 | 三档材质：`glass`（`lg-regular`，数据页默认）/ `clear`（`lg-clear`，压在照片视频上、文字仍是主题色）/ `media`（`lg-media-chip`，游戏 HUD 恒白字深底）。**media 档不加 `border`**，只保留柔光带 |
| `anchorOf` | tooltip.tsx:64 | 量触发元素 `getBoundingClientRect()`，默认弹在上方，上方不足 96px 翻到下方；只给候选中心点，**不做夹取** |
| `TooltipPanel` | tooltip.tsx:150 | 门户渲染主体。`useLayoutEffect` 量出真实宽度后把中心夹在视口内（贴边图标的气泡不会被推出屏幕），再用 `translate(calc(-50% + Npx), …)` 定位；`key={seq}` 保证每次打开重放入场 |
| `TOOLTIP_PANEL` | tooltip.tsx:142 | 共用外观：`animate-fade-in`（纯位移）+ `rounded-xl` + `px-3 py-2 text-xs leading-relaxed` + `max-w-[min(20rem,…)]` + `whitespace-normal break-words`（**允许换行**，长说明不会被拉成一条长带） |
| `useTooltipApi` | tooltip.tsx:82 | 状态机：`anchor` / `seq` / `open` / `close`；滚动与窗口缩放时直接收起，避免气泡飘在错位处 |
| `useTriggerHandlers` | tooltip.tsx:186 | 触发器共用逻辑：延迟弹出 + 离开即收 + 卸载清定时器 |
| `GlassTooltip` | tooltip.tsx:214 | 触发容器 `relative inline-flex`，只响应 hover；调用方的 `onMouseEnter/onMouseLeave` 仍会被转发 |
| `GlassTooltip.Content` | tooltip.tsx:250 | `role="tooltip"`。**触屏（`useSupportsHover()` 为 false）不渲染** —— 触屏没有悬停，气泡永远不显形，且它的定位层可能接住手指点击 |
| `TooltipProps` / `Tooltip` | tooltip.tsx:271 / :277 | 额外响应 `onFocusCapture`/`onBlurCapture`（键盘聚焦也弹出），其余同 `GlassTooltip` |
| `Tooltip.Content` | tooltip.tsx:315 | 与 `GlassTooltip.Content` 同实现（共用 `TooltipPanel`），差别仅在上面的触发方式 |

**备注**：
- 用法固定为「容器 + `.Content` 兄弟节点」：`<GlassTooltip><X/><GlassTooltip.Content>…</GlassTooltip.Content></GlassTooltip>`。`variant` 通过 Context 下发，写在容器上即可。
- **入场只做位移/缩放，绝不做淡入**：`opacity < 1` 会让玻璃宿主成为 backdrop root，`backdrop-filter` 当场失效（`globals.css` §动效系统 的硬约束，`.animate-fade-in` 是纯位移实现）。
- **不要再在提示里写公式**：这是给用户看的一句话说明，不是技术文档。口径细节留在 `utils/gachaPulls.ts` 的注释里。
- 长文案（日志全文、文件路径）也可以走它，但**装在 `pointer-events-none` 的浮层里的 `title` 是死代码**（永远不触发），别在那里补提示。

## `src/components/ui/radio-group.tsx`
**职责**：原生单选组（radio group），不依赖 Radix ToggleGroup。用于「N 选一」且需要明确必选语义的场景（如设置页的网络代理协议 HTTP / SOCKS5）。
**导出**：`GlassRadioGroup`（`Object.assign` 复合组件，挂在 `GlassRadioGroup.Item` 上）、类型 `GlassRadioGroupProps`、`GlassRadioGroupItemProps`
**主要依赖**：`react`（Context/useRef/useMemo）、`@/lib/utils`（`cn`）。**不依赖** `@radix-ui/react-toggle-group`——Radix 的 `type` 只接受 `single`/`multiple` 与旧实现冲突。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `GlassRadioGroupProps` | radio-group.tsx:4-19 | `value`（必填当前值）、`onValueChange?`、`children?`、`className?`、`isDisabled?`、`aria-label?`、`orientation?`（`horizontal`(默认)/`vertical`，仅影响方向键） |
| `GlassRadioGroupItemProps` | radio-group.tsx:21-26 | `value`（必填）、`children?`、`className?`、`isDisabled?` |
| `RadioGroupContext` | radio-group.tsx:28-38 | 内部 Context：`value`/`onValueChange`/`isDisabled`/`orientation`/`register`/`order` |
| `GlassRadioGroupRoot`（私有） | radio-group.tsx:47-147 | 根容器：`role="radiogroup"` + `aria-orientation`；←/→（纵向为 ↑/↓）轮转并聚焦下一项；注册表用 `Map` 保存各 item 的 DOM 节点 |
| `GlassRadioGroupItem`（私有） | radio-group.tsx:149-197 | 每项为原生 `<button role="radio" aria-checked>`，选中项 `tabIndex=0`、其余 `-1`（roving tabindex），重复点击不重复触发 `onValueChange`；左侧小圆点表达选中态 |
| `GlassRadioGroup`（export） | radio-group.tsx:199-201 | `Object.assign(GlassRadioGroupRoot, { Item: GlassRadioGroupItem })` |

**备注**：`GlassRadioGroup.Item` 必须在 `GlassRadioGroup` 内部使用（否则抛错「必须放在 GlassRadioGroup 内部」）；默认横向、整组宽度 `w-fit`，容器胶囊边框与 `ToggleGroup` 保持一致但内边距/字号更大（`h-8`、`text-sm`）以便承载协议名。

## `src/components/ui/remote-thumb.tsx`
**职责**：远程缩略图组件（2026-11 新增）：先把 http(s) 地址经 `cacheManager`（后端 `download_image` → 本地文件 → blob URL）下载缓存再显示；**加载失败或地址为空回退为首字母占位块**，加载中显示 pulse 占位。挂载期间 `request` 持有缓存引用防 blob 被回收，卸载 `release`。当前使用方：`/building` 页面（干员头像 `char/portrait/{charId}.png`）、`/game-data` 页面（章节/集成战略/保全封面、历险签约图标；该页面保证 `src` 非空才挂载，无封面条目不再渲染占位）。

**导出**：`RemoteThumb`。
**主要依赖**：`react`（useState/useEffect）、`clsx`、`@/utils/imageCacheManager`（`cacheManager`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `RemoteThumb` | remote-thumb.tsx:19 | props：`src?`（远程地址，空则直接渲染占位）、`alt`（占位字母与 aria-label）、`className?`（尺寸/圆角，占位与图片共用）、`fallbackClassName?`（占位块追加样式） |

**备注**：与 `<Img>` 的区别——`Img` 在下载失败时永远停留在 animate-pulse 占位（无法区分失败），本组件通过自己持有 `cacheManager.load` 的 Promise 区分加载中/失败。引用计数模型与 `Img` 相同（mount 时 request、unmount/release）。成功后渲染裸 `<img>`（object-cover）。

## `src/components/ui/glass/index.ts`
**职责**：玻璃拟态风格统一出口（barrel）：把各基础文件里的 `Glass*` 组件与类型再导出，供 `@/components/ui/glass` 一键引入。
**导出**：见下表（32 行导出语句）
**主要依赖**：同目录上级各模块（`../button`、`../radio-group`、`../modal` 等 20 个来源文件）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `GlassButton` + 4 个类型 | glass/index.ts:1 | 来自 `../button` |
| `GlassCard` + `GlassCardProps` | glass/index.ts:2 | 来自 `../card` |
| `GlassInput` + `GlassInputProps` | glass/index.ts:3 | 来自 `../input` |
| `GlassSwitch` + `GlassSwitchProps` | glass/index.ts:4 | 来自 `../switch` |
| `Slider` | glass/index.ts:5 | 来自 `../slider`（无 Glass 前缀） |
| `GlassCheckbox` + 类型 | glass/index.ts:6 | 来自 `../checkbox` |
| `GlassChip` + `GlassChipProps`、`GlassChipTone` | glass/index.ts:7 | 来自 `../badge` |
| `GlassSkeleton` + 类型 | glass/index.ts:8 | 来自 `../skeleton` |
| `GlassKbd` + 类型 | glass/index.ts:9 | 来自 `../kbd` |
| `GlassAlert` + `GlassAlertProps`、`GlassAlertStatus` | glass/index.ts:10 | 来自 `../alert` |
| `GlassTooltip` + 类型 | glass/index.ts:11 | 来自 `../tooltip` |
| `GlassLabel` + 类型 | glass/index.ts:12 | 来自 `../label` |
| `GlassLink` + 类型 | glass/index.ts:13 | 来自 `../link` |
| `GlassSpinner` + 类型 | glass/index.ts:14 | 来自 `../spinner` |
| `GlassProgressCircle`、`GlassMeter` | glass/index.ts:15 | 来自 `../progress` |
| `GlassTable` | glass/index.ts:16 | 来自 `../table` |
| `GlassNumberField` + 类型 | glass/index.ts:17 | 来自 `../number-field` |
| `GlassSelect` + `GlassSelectProps`、`GlassSelectOption` | glass/index.ts:18 | 来自 `../select` |
| `GlassRadioGroup` + `GlassRadioGroupProps`、`GlassRadioGroupItemProps` | glass/index.ts:19-23 | 来自 `../radio-group`（单选组，`GlassRadioGroup.Item` 复合用法） |
| `GlassInputOTP` + 类型 | glass/index.ts:24 | 来自 `../input-otp` |
| `GlassModal`、`GlassModalCompound`、`GlassAlertDialog`、`GlassAlertDialogCompound` + 2 类型 | glass/index.ts:25-32 | 来自 `../modal` |

**备注**：此桶**不含**无 Glass 前缀的组件（`Button`、`Input`、`Checkbox`、`Select`、`Table`、`Kbd` 等），也不含 `EmptyState`、`StatusBadge`、`LoadingBlock`、`ConfirmDialogHost` 等业务化组件——这些需直接从各自文件引入。

## `src/components/primitives.ts`
**职责**：tailwind-variants 定义的排版原语（渐变大标题、副标题）。
**导出**：`title`、`subtitle`
**主要依赖**：`tailwind-variants`（^4.0.1，`tv`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `title` | primitives.ts:3 | 渐变文字标题。variants：`color`（violet/yellow/blue/cyan/green/pink/foreground 七种渐变）、`size`（sm/md/lg，默认 md）、`fullWidth`；compoundVariants 为所有 color 附加 `bg-clip-text text-transparent bg-gradient-to-b`（:27-40）。用法 `title({ color: "violet", size: "lg" })` |
| `subtitle` | primitives.ts:43 | 副标题 `text-lg lg:text-xl text-muted`；variant `fullWidth`（默认 `true`，`!w-full`） |

**备注**：渐变色值是硬编码十六进制（如 `#FF1CF7`），与主题 token 不联动。

## `src/components/icons.tsx`
**职责**：业务图标集合——品牌图标（内联 SVG）、lucide 图标的 MorphIcon 封装、以及 key 到图标的映射表 `CardIcon`。
**导出**：`Logo`、`DiscordIcon`、`TwitterIcon`、`GithubIcon`、29 个命名图标、3 个别名、`CardIcon`
**主要依赖**：`lucide`（^1.70.0，35 个图标）、`morphicons/react`（`MorphIcon`）、`@/components/morph-icon`（`createMorphIcon`、`IconSvgProps`）、`morphicons`（`IconInput` 类型）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `Logo` | icons.tsx:43 | 品牌 Logo SVG（32x32 viewBox），props：`size`（默认 36）/`height` + 全部 SVGProps |
| `DiscordIcon` | icons.tsx:64 | 内联路径的 Discord 图标（createMorphIcon 接收路径数组） |
| `TwitterIcon` | icons.tsx:68 | Twitter/X 图标 |
| `GithubIcon` | icons.tsx:72 | GitHub 图标 |
| `MoonIcon`/`SunIcon`/`ComputerIcon`/`HeartIcon`/`SearchIcon`/`HomeIcon`/`ChartIcon`/`SettingsIcon`/`UsersIcon`/`ProjectsIcon`/`CalendarIcon`/`HelpIcon`/`DeveloperIcon`/`AccountIcon`/`StarIcon`/`GachaIcon`/`MedalIcon`/`BookmarkIcon`/`TagIcon`/`FolderIcon`/`BellIcon`/`PlusIcon`/`ChevronLeftIcon`/`EditIcon`/`TrashIcon` | icons.tsx:76-100 | lucide 图标（Moon/Sun/Monitor/Heart/Search/Home/BarChart3/Settings/Users/FolderOpen/Calendar/HelpCircle/Code/User/Star/Sparkles/Award/Bookmark/Tag/Folder/Bell/Plus/ChevronLeft/Pencil/Trash2）的 MorphIcon 封装 |
| `TerminalIcon`/`CopyIcon`/`ExternalLinkIcon`/`GamepadIcon` | icons.tsx:101-104 | lucide 图标（Terminal/Copy/ExternalLink/Gamepad2）的 MorphIcon 封装，用于游戏启动快捷弹窗的命令/快捷方式/Steam 板块 |
| `MapIcon`/`SatelliteIcon`/`ClockIcon`/`FactoryIcon` | icons.tsx:105-109 | lucide 图标（Map/Satellite/**Clock**/**Factory**）的 MorphIcon 封装；Clock 用于侧栏「公开招募」，Factory 用于侧栏「基地数据」 |
| `MoonFilledIcon`/`SunFilledIcon`/`HeartFilledIcon` | icons.tsx:106 | 上述三个图标的再导出别名 |
| `CARD_ICON_MAP` | icons.tsx:110 | 24 个 key（home/chart/users/star/heart/bookmark/tag/folder/calendar/bell/settings/account/search/developer/projects/file/map/satellite/award/user/help/factory/sprout/**clock**）→ lucide 图标数据 |
| `CardIcon` | icons.tsx:134 | props：`iconKey`（必填）、`size`（默认 24）、`className` + SVGProps；**key 未命中映射时回退为纯文本 span 显示 key 本身**（:141）；渲染前剥离 `from/to/ref`（:142） |

**备注**：`PlusIcon`/`ChevronLeftIcon`/`EditIcon`/`BellIcon` 等名称与 `ui/app-icon.tsx` 中的同名导出重复，来自不同模块，import 时务必确认路径。

## `src/components/morph-icon.tsx`
**职责**：morphicons 的工厂函数——把 lucide/路径数据包成支持 `size` 属性、可转发 ref 的统一图标组件。
**导出**：`createMorphIcon`、类型 `IconSvgProps`、`MorphHandle`、`IconInput`
**主要依赖**：`morphicons/react`（`MorphIcon`、`MorphHandle`）、`morphicons`（`IconInput`）、`react`

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `MorphHandle` / `IconInput` | morph-icon.tsx:5 | 从 morphicons 包转出的类型（ref 句柄 / 图标输入数据） |
| `IconSvgProps` | morph-icon.tsx:7 | `React.SVGProps<SVGSVGElement>` + `size?: number` |
| `createMorphIcon` | morph-icon.tsx:11 | 入参 lucide 图标或路径数组；返回 `forwardRef<MorphHandle, IconSvgProps>` 组件，透传 `size/className/style` 及其余 SVG 属性，剥离 `from/to/ref`（:14）；`displayName` 固定为 `"MorphIcon"` |

**备注**：这是 `app-icon.tsx` 与 `icons.tsx` 全部图标的公共底座；图标切换动效由 `morphicons` 库内部提供。

---

## 附：跨文件注意点

1. **`StatusDot` 重名双实现**：`app-icon.tsx:41`（`pulse` + `size`）与 `status-dot.tsx:41`（`ping`，固定 12px）。
2. **图标导出重名**：`icons.tsx` 与 `app-icon.tsx` 均导出 `PlusIcon`、`ChevronLeftIcon`、`EditIcon`、`BellIcon`。
3. **死/无效 props**：`input.tsx` 的 `variant`、`isClearable`；`modal.tsx` 的 `Backdrop.variant` 与 `Container.scroll`；`badge.tsx` 的 cva `variant/color` 变体值为空串（实际配色由 tone 表决定）。`tooltip.tsx` 的 `delay` **已实现**（默认 120ms），不再属于此项。
4. **注释与实现不符**：`back-to-top.tsx:8-9` 注释称超过 50% 显示，实际 `p > 20`（:32）。
5. **尺寸序列异常**：`modal.tsx:44-52` 中 `xl` 1100px 大于 `2xl` 1000px。
6. **层级风险**：`GlobalAlertHost` 为 `z-50`，modal/AlertDialog 遮罩为 `z-[100]`，Select 菜单 `z-[9999]`，BackToTop 为 `z-[10003]`。
7. **依赖包名**：图标库为 `lucide`（v1.70.0）而非常见的 `lucide-react`；动效图标为 `morphicons`（v2.0.2，2.0 起 filled 变体真实渲染为填充）。
8. **`GlassSelect` 关闭策略**：菜单打开时任意滚动（capture 阶段）都会关闭菜单（select.tsx:42）。
9. **`Select` 静默不渲染**：未提供 `onValueChange`/`onChange` 时返回 `null`（select.tsx:148）。
10. **`confirmDialog` 依赖 Host**：未挂载 `ConfirmDialogHost` 时永远 resolve `false`（confirm-dialog.tsx:18）。

## `src/components/ui/media-pager.tsx`
**职责**：媒体翻页器 —— **图片与视频共用同一个舞台**，一次只显示一项，左右滑动/箭头/圆点切换；图片可点开进 `ImageViewer`。

**导出**：`MediaPager`（props: `items: MediaItem[]` / `onOpenImage(imageIndex)` / `alt`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `STAGE_MAX_HEIGHT` / `IMAGE_MAX_HEIGHT` | media-pager.tsx:8-11 | 舞台与单图的高度上限（`min(56vh,620px)` / `min(52vh,580px)`） |
| `SWIPE_SLOP` | media-pager.tsx:14 | 8px，判定「点击」还是「滑动」的阈值 |
| `SWIPE_RATIO` | media-pager.tsx:16 | 0.16，触发翻页所需的横向位移占容器宽度比例 |
| `PagerImage` | media-pager.tsx:约 40 | 单张图片，**走 `useCachedImage`**（不是裸 URL）；按自然尺寸封顶适配不同尺寸 |
| `MediaPager` | media-pager.tsx:约 190 | 单张显示 + 滑动/箭头/圆点切换；视频项自行渲染 `HlsVideo` |

**备注**：
- **为什么把视频并进来**：原先视频单独占左栏下方一块，视频帖左栏很高、图片帖很矮，弹窗高度随内容跳动；两项媒体同时存在时左栏被撑得更长。合并后舞台统一，切图/切视频不改变布局。
- **不同尺寸的图片**：舞台用「自然尺寸封顶 + `object-contain`」—— 小图（如 459×689）保持原尺寸不放大、不糊；大图（如 4000×6000）等比缩进 `max-h` 框内，不裁内容。加载中用服务端 `width/height` 先算 `aspect-ratio` 占位，切换时高度不跳。
- 视频项**不接管指针事件**：否则点播放条、拖进度条会被当成翻页手势。
- 视频的档位/时长移到底部与圆点同一行，不再单独占一块。
- **视频帖不显示封面图**：`buildMediaItems` 会把与 `video.cover` 同一张的图从图集里剔除（见 `viewerImages`），点开视频帖直接落在播放器上。
- 媒体序列由 `utils/feedMedia.ts` 的 `buildMediaItems` 生成（图片在前、视频在后）。
- **不用 emoji / 字符画**：计数徽标用 `PlayIcon`，翻页用 `ChevronLeftIcon` / `ChevronRightIcon`（`components/ui/app-icon.tsx`）。
- ⚠️ **本目录下所有图片都必须经 `useCachedImage`（后端 `download_image`）**，不能把 CDN 裸 URL 直接塞进 `<img>`：部分 WebView 环境下裸 URL 加载不出来，表现为「缩略图能看、放大一片黑」「主图正常、缩略图条全是裂图」。涉及 `PagerImage`、`ImageViewer` 主图与 `ThumbImage`、`HlsVideo` 的 `CachedPoster` / `poster`。

## `src/utils/feedMedia.ts`
**职责**：把图集与视频合并成统一的 `MediaItem[]` 序列，供 `MediaPager` 消费；并提供图片/视频的展示档位与尺寸解析。

| 符号 | 说明 |
| --- | --- |
| `MediaItem` | 联合类型：`{kind:"image",image,imageIndex}` \| `{kind:"video",video}` |
| `viewerImages(images, videos)` | **查看器序列**：剔除被当成视频封面的那张图（剔完为空则回退原数组） |
| `buildMediaItems(images, videos)` | 图片在前、视频在后；图片项的 `imageIndex` 等于它在 `viewerImages` 里的下标 |
| `preferredImageUrl(image)` | 弹窗内展示档位：`fullScreen` → `fullScreenLandscape` → `halfScreen` → 原图 |
| `imageSize(image)` / `videoSize(video)` | 字符串宽高 → 数字（解析失败按 0），用于给舞台预留 `aspect-ratio` |
| `preferredVideoInfo(video)` | 优先 720P，其次第一档 |
| `mediaThumbnail(item)` | 图片取自身 URL，视频取 `cover` |

> ⚠️ `imageIndex` **不能用 `imageList` 的原始下标**：视频封面被剔除后两者会错位，表现为「点第二张，放大的是第一张」。查看器与翻页器必须都取 `viewerImages` 的同一份结果。

## `src/components/ui/image-viewer.tsx`
**职责**：全屏图片查看器 —— 缩放（1x~8x）、拖拽平移、旋转（90° 步进）、多图翻页、**点空白关闭**。

**导出**：`ImageViewer`（props: `images` / `index: number \| null` / `onIndexChange` / `onClose` / `alt`）、`ImageViewerImage`（接口）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `MIN_SCALE` / `MAX_SCALE` | image-viewer.tsx:7-8 | `1` / `8` |
| `ZOOM_STEP` | image-viewer.tsx:10 | `1.25`，滚轮/按钮/捏合的单档倍率 |
| `DOUBLE_CLICK_SCALE` | image-viewer.tsx:12 | `2.5`，双击放大目标 |
| `ROTATE_STEP` | image-viewer.tsx:14 | `90`，每档旋转角度 |
| `ThumbImage` | image-viewer.tsx:约 600 | 底部缩略图（走 `useCachedImage`，避免一排裂图） |
| `clampOffset` | image-viewer.tsx:约 200 | **边界夹紧**：按「图片 contain 后的实际显示尺寸 × scale」，旋转 90/270 时宽高互换；`scale<=1` 直接归零 |
| `applyScale` | image-viewer.tsx:约 175 | 夹到 [1,8]；缩回 1x 时位移归零 |
| `zoomBy` | image-viewer.tsx:约 240 | 相对倍率缩放，并按新 scale 重新夹紧位移 |
| `handleBlankClick` | image-viewer.tsx:约 280 | 点空白处关闭：根层 / 顶栏 / 舞台 / 居中层**各自**判 `target === currentTarget` |
| `originRect`（prop） | image-viewer.tsx | 被点击那张大图的屏幕矩形，供入场 FLIP 动画用；`null` 时退化成默认的轻微放大 |
| `activeOrigin` / `computedOriginRef` | image-viewer.tsx | 本次入场实际使用的起点矩形 / 上一次**算过**的起点（按引用比较）。点底部缩略图条会换一个新 `DOMRect`，从而重播动画；普通左右翻页起点不变，**不重播**（否则每翻一张都闪） |
| `entryFrom` | image-viewer.tsx | 算出来的 `{x, y, scale}`，写进 `--viewer-from-x/y/scale` |

**交互**：
- 滚轮 / 双击 / 按钮 / 双指捏合 → 缩放；放大后可拖拽平移（`cursor: grab/grabbing`）
- `←` `→` 翻页、`+` `-` 缩放、`R` 旋转、`0` 复位、`Esc` 关闭
- 顶栏显示 `当前/总数` 与 `缩放% / 角度`；底部缩略图条可直达
- **点图片以外的空白处关闭**

**打开动画（FLIP）**：
- 黑底用 `.viewer-shell-in` 快速浮现（`--lg-dur-base`，只动 opacity —— 查看器里外都没有 `backdrop-filter`，不存在破坏玻璃的问题）。
- 图片用 `.viewer-image-in` 从**被点击的那张缩略图位置**长到最终位置：起点位移/缩放由 `useLayoutEffect` 量出来写进 CSS 变量，`transform-origin` 保持图片中心。
- 用 `useLayoutEffect` 而不是 rAF/`useEffect`：它在 DOM 挂载后、**浏览器绘制前**同步跑完，算完立刻同步重渲染，第一帧画出来就是正确起点，不会先按默认缩放进场再跳一下。
- 缩略图是 `object-cover`（裁切）、查看器是 `object-contain`（完整），所以起点缩放取两边的**几何平均**，只决定「从多大开始」；位移对准缩略图中心 —— 起点**位置**准确比尺寸重要。
- ⚠️ **翻页不重播**：`computedOriginRef` 按 `DOMRect` **引用**判断「起点变了没有」，只有点缩略图条（每次传新矩形）或重新打开才会重算。

**备注**：
- **portal 到 `document.body`**：查看器必须盖在详情弹窗之上；留在弹窗 DOM 里会被父级 `overflow-y-auto` 裁剪，也会被父级 z-index 上下文限制（`z-[10020]`）。
- ⚠️ **「点空白关闭」必须在每一层都判**：舞台与居中层都是 `w-full / h-full` 铺满的，点在图片旁边时命中的是**居中层**而不是根层；只在根层判断会出现「点空白没反应」。`ToolButton` 与缩略图按钮要 `stopPropagation`，否则点按钮会连着关窗。
- **不同尺寸的图片**：`max-h-full max-w-full object-contain` + `width/height: auto` —— 小图按自然尺寸居中（不放大、不糊），大图等比缩到视口内（不裁切）；`clampOffset` 里同样按 `min(…, 1)` 不放大，小图的平移边界才正确。
- 打开时锁 `body` 滚动（查看器全屏，背后不应还能滚）。
- **拖拽中 `transition: none`**：否则位移滞后手指、感觉发黏。缩放/吸附才用过渡。
- 关闭或切图时重置缩放/旋转/位移，避免下次打开还是歪的。
- 双指捏合走 `touch` 事件而非 pointer events（多指时后者语义弱）。
- **图标一律 morphicons**（`ZoomInIcon`/`ZoomOutIcon`/`RotateIcon`/`RotateBackIcon`/`ResetIcon`/`CloseIcon`/`ChevronLeftIcon`/`ChevronRightIcon`，见 `app-icon.tsx`），不用 `−` `+` `↺` `↻` `⤢` `✕` 这类字符画。

## `src/components/ui/hls-video.tsx`
**职责**：HLS（`.m3u8`）播放器封装，**自带一套自绘控件**（不使用浏览器原生 `controls`）。森空岛视频是 HLS + 带过期 `auth_key` 的签名地址；桌面 Tauri 用的是 WebView2、移动端是 Android WebView，**都不保证**原生支持 HLS，因此统一走 `hls.js`。

**导出**：`HlsVideo`（props: `src` / `poster` / `className` / `autoPlay` / `loop`）、`CachedPoster`（文件内 `ControlButton`、`formatTime`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `MEDIA_SCHEME` | hls-video.tsx:约 24 | `skland-media`，与 Rust 侧常量一致 |
| `PROXY_ORIGIN` | hls-video.tsx:约 38 | **平台相关**的代理前缀（见下） |
| `toProxyUrl(url)` | hls-video.tsx:约 57 | 把森空岛视频地址改写成 `${PROXY_ORIGIN}?u=<urlencoded>` |
| `formatTime(seconds)` | hls-video.tsx:约 63 | 秒 → `m:ss` / `h:mm:ss`（未知时长给 `0:00`） |
| `HlsVideo` | hls-video.tsx:约 125 | 播放器组件；失败或 `src` 为空时回退成 `poster` 图片 |
| `failed` state | — | fatal 错误后置真 → 渲染 poster，**不重试** |
| `ready` state | — | `onLoadedData` / `onPlaying` 后撤掉 `poster`，避免「声音在走、画面还是封面」 |
| `playing` / `buffering` | — | 驱动中央大播放按钮 / 缓冲环 |
| `currentTime` / `duration` / `buffered` | — | 驱动时间文本与进度条三段（已播放 / 已缓冲 / 底轨） |
| `muted` / `volume` / `isFullscreen` | — | 驱动音量与全屏图标 |
| `controlsVisible` + `hideTimerRef` | — | 鼠标静止 2.4s 后淡出控件与光标；**暂停时不隐藏**（否则找不到播放键） |
| `scrubbingRef` | — | 拖进度条 / 键盘调进度期间为真，暂停 `timeupdate` 回写，避免手柄与播放头打架 |
| `togglePlay` / `toggleMute` / `handleSeek` / `handleVolume` / `toggleFullscreen` | — | 各控制项的操作，末尾都会 `showControls()` 续命计时器 |

**控件布局**：
- 中央：缓冲时加载环 / 暂停时大号播放按钮（`h-12 w-12` 圆形半透明黑底）
- 底部浮层：黑色**由下往上**渐变（`from-black/80 via-black/35 to-transparent`），保证白字在任何画面上可读
  - 进度条：自绘轨道（`h-1` 圆角）+ 已缓冲段（`bg-white/40`）+ 已播放段（`bg-primary`）+ hover 出现的圆形手柄；上层盖一个**完全透明**的原生 `<input type=range>`，借它的键盘/无障碍语义
  - 按钮行：播放/暂停、`当前 / 总时长`（`tabular-nums` 防抖）、静音 + 音量条、全屏
- 音量条默认收起，hover 音量按钮或聚焦时展开（宽度过渡，不是 `display` 切换，保留可聚焦性）

**备注**：
- ⚠️ **代理 URL 的形态必须与平台一致**：WebView2 / Android WebView 不支持非标准协议，wry 把自定义协议包成
  `http(s)://<scheme>.localhost/<path>`；只有 macOS / Linux(WebKitGTK) 是 `<scheme>://localhost/<path>`。
  所以 `PROXY_ORIGIN` 是 `http://skland-media.localhost/fetch` 或 `skland-media://localhost/fetch`。
  **写成 `skland-media://fetch?u=…` 时 WebView2 根本不拦截**，请求直接失败 —— 这就是「推流页视频一直不播、
  后端一条 `[media-proxy]` 日志都没有」的根因。
- **视频地址必须先过代理**：CDN 只对 `game.skland.com` 回 CORS 头，hls.js 用 XHR 拉 m3u8/分片会被同源策略拦掉（图片走 `<img>` 的 no-cors 不受限，所以曾经「图片能显示、视频加载出错」）。代理实现见 `src-tauri/src/utils/media_proxy.rs`。
- **为什么不用原生 `controls`**：WebView2 是白色一条、Android WebView 又是另一套，与应用的玻璃语言不是一套，且无法表达「已缓冲段 / 加载环 / 静音」这些状态。自绘后两端一致。
- ⚠️ **全屏尺寸必须写 CSS，不能用 `fullscreen:` 变体**：Tailwind v4 **没有**内置该变体（本项目只自定义了 `narrow` / `wide`），写了会被静默丢弃，全屏后仍是小尺寸加大片黑边。正解是 `globals.css` 的 `.hls-video-shell:fullscreen { width:100vw; height:100vh }` —— 全屏元素被提升到 top layer 后，祖先的 `overflow-hidden` / `max-height` 不再约束它，但**元素自身尺寸仍取原计算值**（推流页外层有 `aspect-ratio` + `max-height:52vh`），所以必须显式铺满。
- ⚠️ **键盘监听要收窄到「焦点在壳内」**：`image-viewer.tsx` 同样在 `window` 上监听 keydown。若播放器允许「焦点在 body 也算」，查看器开着时按空格会让**背后**视频暂停/播放。所以守卫条件是 `shell.contains(document.activeElement)`，点画面时由 `handleStageClick` 主动 `focus()`。
- 键盘：空格 / `K` 播放暂停、`←` `→` 退/进 5s、`M` 静音、`F` 全屏。
- `enableWorker: false`：自定义协议 + worker 组合在部分 WebView 取不到数据。
- 仅当 `video.canPlayType("application/vnd.apple.mpegurl")` 为真（Safari/iOS）时才直连 `<video src>`，其它一律 `new Hls(...)`。
- 只对 `data.fatal === true` 的错误做回退：非 fatal（换码率、分片重试）交给 hls.js 自己恢复。
- **`poster` 走 `useCachedImage`**：裸 CDN URL 塞进 `poster` 时 WebView 不带 Referer，封面会被 CDN 拒绝，表现为「视频没起来时只有一块黑」。
- `auth_key` 过期 ⇒ 403 ⇒ fatal ⇒ 回退封面。重新打开详情页会拿到新签名地址，所以不做自动重试。
- `maxBufferLength: 24`：点播场景给足缓冲，拖进度条时才不会反复重新请求。
- `video.play()` 的 rejection 只记日志、**不当失败**：自动播放被浏览器策略拦下是正常情况，用户点一下就播。
- hls.js 在 `vite.config.ts` 里单独拆成 `vendor-hls` 块（578 kB），只在打开媒体推送页时才加载。
