# 对话框与交互组件 — 文件功能参考

> 逐文件精读源码生成。行号基于当前工作区版本，仅用于快速定位。
> 覆盖 `src/components/` 下 26 个对话框/交互类文件（含首次启动引导流程、主界面蒙版引导与引导静态示例页）。

## `src/components/custom-modal.tsx`
**职责**：应用级 Modal 兼容层，把自研 `GlassModal`（液态玻璃）包装成语义化的头部/主体/底部结构，并保留向后兼容的 `size` 语义。全项目业务弹窗（账户切换、添加卡片、选人、标签页编辑等）均基于此层构建。
**导出**：`CustomModal`、`CustomModalHeader`、`CustomModalBody`、`CustomModalFooter`
**主要依赖**：`react`（`forwardRef`）、`@/components/ui/modal`（`GlassModal` 复合组件）、`@/components/ui/app-icon`（`CloseIcon`）、**`@/hooks/useMediaQuery`（`useIsBelowSm`）**

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `ModalSize` | custom-modal.tsx:5 | 类型别名 `"xs" \| "sm" \| "md" \| "lg" \| "full" \| "cover"`，声明后未被任何代码引用（见备注） |
| `SIZE_CONFIG` | custom-modal.tsx:11 | size → `{ size, widthClass }` 映射表。键为 `sm/md/lg/xl/2xl/3xl/4xl/5xl`，值分别映射到 `GlassModal` 的 `xs~2xl` 宽度档；`xl` 用于角色详情/选人、`2xl` 用于账户切换；`3xl/4xl/5xl` 均降级为 `2xl`；所有档位 `widthClass` 都是 `w-full` |
| `CustomModalProps` | custom-modal.tsx:25 | 接口定义，见下行 props 说明 |
| `CustomModal` | custom-modal.tsx:36 | 弹窗容器。关键 props：`isOpen`（布尔，受控开关）、`onClose`（关闭回调，`GlassModal` 的 `onOpenChange` 收到 `false` 时触发）、`children`（内容，须自行组合 Header/Body/Footer）、`size`（`keyof SIZE_CONFIG`，默认 `"md"`，非法值回退 `md`）、`disableBackdropClick`（默认 `false`；为 `true` 时禁止点击遮罩关闭）、`height`（`"auto" \| "fixed"`，默认 `auto`）。渲染结构：`GlassModal > Backdrop(z-[100]) > Container(placement="center", scroll="inside") > Dialog`，Dialog 为 `!p-0` 纵向 flex 列。**高度上限改用 `dvh`**（`!max-h-[85dvh] sm:!max-h-[90vh]`）—— 移动端浏览器地址栏收起/展开时 `vh` 不会变，弹窗会超出实际可见区域 |
| `ModalHeaderProps` | custom-modal.tsx:79 | 头部 props：`children`、`onClose?`、`rightContent?`、`className?` |
| `CustomModalHeader` | custom-modal.tsx:86 | 底部分隔线的标题栏。左侧为标题，右侧容器渲染 `rightContent`；传入 `onClose` 时在最右侧绝对定位一个 `aria-label="Close"` 的关闭按钮（18px `CloseIcon`），可与 `rightContent` 并存。**窄屏**：内边距收紧（`px-4 py-3 sm:px-6 sm:py-3.5`）、标题降一档并可截断（`text-base sm:text-lg` + `truncate`）、顶部加一个抓手（`.mobile-sheet-grip`）；关闭按钮 `p-2`（原 `p-1.5`） |
| `ModalBodyProps` | custom-modal.tsx:111 | 主体 props：`children`、`className?`、`onScroll?` |
| `CustomModalBody` | custom-modal.tsx:117 | 可滚动内容区（`flex-1 min-h-0 overflow-y-auto scroll-touch`）。用 `forwardRef<HTMLDivElement>` 实现，支持 ref 透传与滚动事件；`displayName` 置为 `"CustomModalBody"`。**窄屏**内边距收紧（`px-4 py-3 sm:px-6 sm:py-4`） |
| `ModalFooterProps` | custom-modal.tsx:132 | 底栏 props：`children`、`className?` |
| `CustomModalFooter` | custom-modal.tsx:137 | 按钮栏（`flex gap-2 border-t`），不自带按钮，由调用方塞入 `GlassButton`。**窄屏**：按钮纵向铺满（`flex-col-reverse [&>*]:w-full`）并吃掉底部安全区（`pb-[calc(0.75rem+var(--safe-area-bottom))]`）—— 拇指可达、且按钮不会被 Android 手势条压住 |

**备注**：
- 层级：Backdrop 固定 `z-[100]`；Dialog 尺寸/滚动由 `GlassModal.Container` 的 `size` + `scroll="inside"` 控制。
- 无 `invoke` / `listen` / i18n，纯展示层。
- 异常：`ModalSize`（line 5）声明了 `xs/full/cover` 但 `SIZE_CONFIG` 无这些键，且该类型未被使用——外部传 `size="xs"` 或 `"full"` 会静默回退到 `md`。
- **窄屏整体形态**：居中卡片 → **底部抽屉**（`useIsBelowSm()` 判定，判定与形变都交给 `GlassModal` 的 `Container`/`Dialog`/`Backdrop`）。`useIsBelowSm()` **只看操作系统**（`isNarrowLayout()`，仅 Android），不随窗口宽度变化 —— 桌面窗口拖窄时弹窗仍是居中卡片。理由见 `ui_components.md` 的 modal 段落。

## `src/components/close-confirm-dialog.tsx`
**职责**：关闭窗口二次确认对话框，让用户选择「最小化到托盘」或「关闭程序」，可勾选记住选择并写入配置。
**导出**：`CloseConfirmDialog`
**主要依赖**：`react`（`useState`）、`react-i18next`（`useTranslation`）、`@/components/ui/glass`（`GlassAlertDialog`、`GlassButton`）、`@/utils/configService`（`setConfig`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `CloseConfirmDialogProps` | close-confirm-dialog.tsx:6 | 接口：`isOpen`（开关）、`onOpenChange(open)`（受控状态回写）、`onConfirm(action)`（`action` 为 `"close" \| "minimize_to_tray"`）、`allowMinimize?`（默认 `true`；为 `false` 时隐藏「最小化到托盘」，系统托盘不可用的环境用它避免窗口藏起来后无法恢复） |
| `CloseConfirmDialog` | close-confirm-dialog.tsx:12 | 组件主体。内部状态 `rememberChoice`（close-confirm-dialog.tsx:14，布尔，「记住此选择」复选框，每次动作后重置） |
| `handleAction` | close-confirm-dialog.tsx:16 | `async (action)`：若 `rememberChoice` 则先 `setConfig("close_action", action)`（close-confirm-dialog.tsx:18），随后 `onConfirm(action)` → `onOpenChange(false)` → 重置复选框 |
| 布局常量/结构 | close-confirm-dialog.tsx:26-99 | `GlassAlertDialog > Backdrop > Container > Dialog`（`sm:max-w-[400px]`）+ `CloseTrigger` + `Header`（warning 图标 + 标题）+ `Body`（提示文案）+ `Footer`（「最小化到托盘」按钮仅在 `allowMinimize` 时渲染，另有「关闭程序」+ 记忆复选框） |

**备注**：
- 无 `invoke` / `listen`。
- i18n：未使用 i18next key，全部走 `i18n.language === "zh"` 三元硬编码文案（close-confirm-dialog.tsx:34、39-41、58、70、80）。
- 按钮：`minimize_to_tray`（`variant="primary"`，圆形图标）/ `close`（`variant="danger"`，叉号图标），均为 `flex-1`。
- 由 `CustomTitlebar` 渲染（custom-titlebar.tsx:283-287）。

## `src/components/account-switch-modal.tsx`
**职责**：账户切换弹窗。支持搜索过滤、当前账户置顶高亮，点击卡片切换全局选中账户并广播变更事件。
**导出**：默认导出 `AccountSwitchModal`
**主要依赖**：`react`（`useState/useEffect/useMemo`）、`react-i18next`、`@/components/ui/glass`（`GlassCard`、`GlassInput`、`GlassSpinner`）、`@/components/custom-modal`（`CustomModal`、`CustomModalHeader`、`CustomModalBody`）、`@/components/icons`（`SearchIcon`）、`@/components/ui/account-avatar`（`AccountAvatar`）、`@/components/ui/empty-state`（`EmptyState`、`EmptyStateUserIcon`）、`@/components/ui/loading-block`（`SkeletonList`）、`@/types`（`resolveServerLabel`）、`@/utils/accountService`（`getAccounts`、`setSelectedAccount`、类型 `Account`）、`@/utils/logger`

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `AccountSwitchModalProps` | account-switch-modal.tsx:21 | 接口：`isOpen`、`onClose`、`currentAccountId?`（当前选中账户 id，用于高亮与置顶） |
| `AccountSwitchModal` | account-switch-modal.tsx:27 | 默认导出组件，弹窗 `size="2xl"`（account-switch-modal.tsx:102） |
| 局部状态 | account-switch-modal.tsx:33-37 | `accounts`（`Account[]`）、`isLoading`、`searchQuery`、`switchingId`（正在切换中的账户 id，防重复点击）、`expectedAccountCount`（骨架屏行数，默认 3） |
| `useEffect`（打开加载 + 事件） | account-switch-modal.tsx:39-48 | `isOpen` 为真时调用 `loadAccounts()`；同时监听 `window` 的 `manualRefresh`（`CustomEvent`），用 `detail.count`（钳制到 3~5）更新骨架屏行数，清理时移除 |
| `loadAccounts` | account-switch-modal.tsx:50 | `async`：`await getAccounts()` → `setAccounts(data ?? [])`，异常写 `logger.error(..., "AccountSwitch")` |
| `filteredAccounts` | account-switch-modal.tsx:62 | `useMemo`。按 `searchQuery` 匹配 `nickname/id/server/userId`（忽略大小写）；排序时 `currentAccountId` 命中项排最前，其余按 `nickname.localeCompare` |
| `handleSwitchAccount` | account-switch-modal.tsx:82 | `async (accountId)`：id 等于当前值直接 `onClose()`；否则 `setSwitchingId` → `apiSetSelectedAccount(accountId)`，成功则 `window.dispatchEvent(new CustomEvent("accountChanged"))` 并 `onClose()`，`finally` 清除 `switchingId` |
| 渲染块 | account-switch-modal.tsx:102-217 | 搜索框（`GlassInput type="search"`，`startContent` 图标）→ 列表区（`max-h-[min(60vh,520px)]`，`-mx-3 px-3 py-1.5` 留缩放余量，纵向滚动 + `overflow-x-hidden`；`isLoading` 显示 `SkeletonList count=expectedAccountCount rowHeight=68`，空结果显示 `EmptyState`，否则逐条渲染 `GlassCard`）→ 底部总数统计。每条卡片：头像 + 昵称 + `GameBadge`（游戏标识，取 `account.game`）+ `ACTIVE` 徽章 + `Lv.x • 服务器` + 森空岛 userId |

**备注**：
- 无 `invoke` / `listen`；本组件内的账户读写全部经 `@/utils/accountService` 封装。
- 事件：`listen`/监听 `window` `manualRefresh`（account-switch-modal.tsx:45）；派发 `window` `accountChanged`（account-switch-modal.tsx:91）。
- i18n key：`account_switch.title`、`account_switch.search_placeholder`、`account_switch.no_accounts_found`、`account_switch.accounts_total`（带 `count` 插值）、`settings.account.skland_account`、`game.*`（经 `GameBadge` 内部取）；未读 i18n 而用 `t(...)` + 硬编码的 `ACTIVE` 徽章（account-switch-modal.tsx:162）。
- 卡片选中态用 `border-2 border-primary bg-primary-50 dark:bg-primary-900/20`，切换中显示 `GlassSpinner size={20} color="primary"`（account-switch-modal.tsx:186；原先这里是 CSS `border` 环，缺口是方头，已统一为项目里的圆头弧指示器）。
- **卡片截断修复**：列表滚动区原先写死 `max-h-[400px]`，账户卡片下缘正好被滚动区边缘切掉一半；现改为 `max-h-[min(60vh,520px)]` 跟视口走（400px 恰好只够放下 4 张卡，第 5 张被切在裁切边缘上；取 60vh 同时为弹窗自身的 `!max-h-[90vh]` 留出余量，避免外层 Body 冒出第二条纵向滚动条）。
- **溢出用 padding 收口，不用删动画**：`GlassCard` 自带 `hover:-translate-y-1 hover:scale-[1.02]`，缩放让卡片水平多出约 1% 宽度，溢出直接顶到滚动容器裁切边缘 → 左右圆角被切，且 `overflow-y:auto` 会把另一轴计算成 `auto`，底部多出一条横向滚动条。修法是给滚动容器加 `px-3 py-1.5` 当缩放余量（padding box 之内的溢出既不被裁切也不算溢出），再用 `-mx-3` 抵消回容器自身，使卡片宽度与原先一致；**hover 动画保留不动**。
- **头像绿点移除**：`AccountAvatar` 不再接受 `showActiveIndicator`，账户头像右下角的绿色激活圆点已删除；选中态只由行尾的 `ACTIVE` 徽章 + 卡片描边表达。

## `src/components/add-card-modal.tsx`
**职责**：仪表盘「添加卡片」弹窗。从卡片注册表读取可选卡片，支持名称搜索 + 标签多选过滤，选中后回调 `onAdd(cardType)`。
**导出**：`AddCardModal`
**主要依赖**：`react`（`useMemo/useState`）、`react-i18next`、`@/components/ui/glass`（`GlassButton`、`GlassCard`、`GlassInput`）、`./custom-modal`（`CustomModal`、`CustomModalHeader`、`CustomModalBody`、`CustomModalFooter`）、`./cards/registry/loader`（`getAvailableCards`）、`@/components/icons`（`CardIcon`、`SearchIcon`）、`@/components/ui/app-icon`（`ChevronRightIcon`）、`./cards/registry/types`（`CardTag`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `AddCardModalProps` | add-card-modal.tsx:15 | 接口：`isOpen`、`onClose`、`onAdd(cardType: string)`（确认回调）、`existingTypes: string[]`（已存在的卡片类型，用于去重过滤） |
| `AddCardModal` | add-card-modal.tsx:22 | 组件主体，弹窗 `size="md"`（add-card-modal.tsx:108） |
| 局部状态 | add-card-modal.tsx:29-32 | `selectedType`（选中的卡片 id，`string \| null`）、`searchText`、`selectedTagIds`（`Set<string>`）、`showFilters`（筛选区展开） |
| `availableCards` | add-card-modal.tsx:35 | `getAvailableCards()`，每次渲染直接调用（未 memo） |
| `allTags` | add-card-modal.tsx:38 | `useMemo([availableCards])`：遍历所有卡片的 `tags`，按 `tag.id` 去重收集出全量标签数组 |
| `getTagLabel` | add-card-modal.tsx:50 | `(tag) => tag.label[i18n.language] \|\| tag.label.en \|\| tag.id`，多语言标签取值 |
| `toggleTag` | add-card-modal.tsx:53 | `(tagId)`：在 `selectedTagIds` 中增删该标签 |
| `displayCards` | add-card-modal.tsx:66 | `useMemo([availableCards, existingTypes, searchText, selectedTagIds, i18n.language])`。过滤规则：①`allowMultiple === false` 且已存在于 `existingTypes` 的卡片剔除；②`searchText` 匹配本地化名称（忽略大小写）；③有选中标签时按「交集非空」（OR 语义）保留 |
| `handleConfirm` | add-card-modal.tsx:91 | 有 `selectedType` 才 `onAdd(selectedType)`，随后清空选择并 `onClose()` |
| `handleClose` | add-card-modal.tsx:99 | 关闭时重置 `selectedType / searchText / selectedTagIds / showFilters`，再 `onClose()` |
| 渲染块 | add-card-modal.tsx:107-233 | 搜索框 → 筛选开关按钮（带已选标签计数角标，`showFilters` 时平铺标签胶囊）→ 卡片列表（空结果显示 `common.no_results_found`；每张卡片为 `GlassCard isPressable`，展示 `CardIcon`、本地化名称/描述、标签 chips）→ `CustomModalFooter`（`Cancel` + `Confirm`，未选中时 `isDisabled`） |

**备注**：
- 无 `invoke` / `listen` / portal。
- i18n key：`dashboard.add_card.title`、`common.search`、`common.show_filters`、`common.hide_filters`、`common.no_results_found`、`common.cancel`、`common.confirm`（均带 `|| "英文兜底"`）。
- 标签选择为多选（可同时选多个 tag，卡片满足任一即可）；卡片选择为单选。

## `src/components/background-tasks.tsx`
**职责**：**后台任务图标 + 任务面板**。标题栏铃铛左侧的入口，**只在存在后台任务时渲染**；点开是贴着图标的下拉浮层（不是全屏抽屉，也不打断当前页面），用**同一套数据格式**列出所有长任务：应用更新下载、游戏更新/部署/校验/预下载、切服、抽卡同步、截图 OCR 索引。
**导出**：`BackgroundTasksButton`（props `className?`、`size?`，默认 14；移动端顶栏用 16）、`formatTaskPercent`、`formatTaskEta`、`formatTaskBytes`
**主要依赖**：`react`（`useState/useEffect/useLayoutEffect/useRef/useCallback`）、`react-dom`（`createPortal`）、`react-i18next`、`lucide`（图标节点）、`morphicons`（`IconNode` / `MorphIcon`）、`@/lib/cn`、`@/utils/taskStore`（`getTasks`、`getRunningTaskCount`、`subscribeTasks`、`requestTaskCancel`、`removeTask`、`clearFinishedTasks`、类型 `BackgroundTask`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `TASK_ICONS` | background-tasks.tsx:35 | 任务类型 → lucide 图标节点：`app-update`/`game-preload`=CloudDownload、`game-update`=Gamepad2、`game-verify`=ShieldCheck、`game-switch`=ArrowLeftRight、`gacha-sync`=Sparkles、`ocr-index`=ScanText |
| `formatTaskBytes` / `formatTaskEta` | background-tasks.tsx:63 / 52 | 与 `launcherService.formatBytes`、启动器按钮的 `m:ss` / `h:mm:ss` **同口径**——同一件事在按钮浮层与任务面板里数字必须一致 |
| `useBackgroundTasks` | background-tasks.tsx:80 | 订阅 `taskStore` 的本地镜像（不能用 `useSyncExternalStore`：`getTasks()` 每次都是新数组，快照不稳定） |
| `TaskProgressBar` | background-tasks.tsx:103 | `percent === null` → 不确定态光带（`.task-progress-indeterminate`）；失败红 / 成功绿 / 取消灰 |
| `TaskRow` | background-tasks.tsx:141 | 单条任务行：图标（按状态换 `CircleCheck`/`TriangleAlert`/`CircleX`）→ 标题 + 百分比 + 取消/移除 → 副标题 → 进度条 → 「阶段 · 条目 · 字节 · 速度 · 剩余」一行 → 当前文件名 |
| `BackgroundTasksPanel` | background-tasks.tsx:264 | `createPortal(document.body)` 的下拉浮层，`lg-regular lg-float-in`，宽 340，右对齐图标右缘并夹在视口内；点外部 / Esc 关闭；顶部「清除已完成」（仅在存在终态任务时显示） |
| `BackgroundTasksButton` | background-tasks.tsx:349 | **`tasks.length === 0` 时返回 `null`** —— 这就是「只有有后台进程时才显示」。运行中画旋转圆环（>1 个任务时右上角角标数字），全部结束后 8 秒内显示结果图标，随后连图标一起消失 |

**备注**：
- 无 `invoke`；状态全部来自 `@/utils/taskStore`（以及 `@/utils/launcherTasks` 事件桥写入的进度）。
- i18n 命名空间：`tasks.*`。
- 挂载点两处：`custom-titlebar.tsx`（桌面右侧区，在铃铛左边）与 `layouts/dashboard.tsx` 的 `MobileTopBar`（移动端顶栏，同样在铃铛左边）。
- 与消息中心的分工：**长任务进度只在任务面板**；消息中心只放「有内容、要回看」的消息（见 `utils_services_a.md` 的 `messageStore` / `taskStore`）。

## `src/components/app-info-drawer.tsx`
**职责**：右侧抽屉式消息中心。展示 `messageStore` 中的全部消息，可一键全部已读，打开时自动把 `info` 类型未读消息标记为已读。
**导出**：`AppInfoDrawer`
**主要依赖**：`react`（`useState/useEffect/useCallback`）、`react-i18next`、`react-dom`（`createPortal`）、`@/utils/messageStore`（`getMessages`、`subscribeMessages`、`markAllRead`、`markRead`）、`@/components/message-card`（`MessageCard`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `AppInfoDrawerProps` | app-info-drawer.tsx:7 | 接口：`isOpen`、`onClose` |
| `AppInfoDrawer` | app-info-drawer.tsx:12 | 组件主体。`msgs` 初始值 `getMessages()`（app-info-drawer.tsx:14），`unreadCount` 为 `!m.read` 计数（app-info-drawer.tsx:15） |
| 订阅 effect | app-info-drawer.tsx:17-19 | `subscribeMessages(() => setMsgs(getMessages()))`，卸载时退订 |
| 自动已读 effect | app-info-drawer.tsx:21-27 | 打开时遍历消息，对 `!read && type === "info"` 的条目调用 `markRead(m.id)` |
| `handleBackdropClick` | app-info-drawer.tsx:29 | `useCallback` 包裹的 `onClose`，绑定在全屏遮罩上 |
| 渲染/portal | app-info-drawer.tsx:33-90 | `isOpen` 为 `false` 时返回 `null`；`createPortal(..., document.body)`。遮罩 `fixed inset-0 z-[200]`，抽屉本体 `fixed inset-y-0 right-0 z-[210] w-[380px] max-w-[85vw] rounded-l-2xl`，并 `stopPropagation` 防止点击抽屉关闭。**窄屏改底部抽屉**（`inset-x-0 bottom-0 w-full max-h-[85dvh] border-t rounded-t-2xl`，`lg:` 断点恢复右侧抽屉形态），并吃掉底部安全区 |
| 内容块 | app-info-drawer.tsx:42-90 | 顶部抓手（仅窄屏 `.mobile-sheet-grip`）→「全部已读」按钮（仅 `unreadCount > 0` 时显示）→ 消息列表（空态为铃铛 SVG + 文案，否则 `msgs.map(m => <MessageCard key={m.id} msg={m} />)`） |

**窄屏行为**：右侧抽屉改成**底部抽屉**（`narrow:` / `wide:` 变体驱动，判据是操作系统而非视口宽度）。原来固定 380px 宽、右侧贴边，在手机上会占掉 2/3 屏宽，背后的消息列表只剩一条缝；而消息中心是竖向内容，底部抽屉能给出完整宽度 + 拇指可达的关闭位置。高度留出顶部安全区，避免被状态栏压住。

**备注**：
- 无 `invoke` / `listen`（数据同步靠 `subscribeMessages` 回调，非 Tauri 事件）。
- i18n key：`messages.mark_all_read`、`messages.empty`（均带 `defaultValue` 兜底）。
- 由 `CustomTitlebar` 的铃铛按钮控制开关（custom-titlebar.tsx:240）。

## `src/components/custom-titlebar.tsx`
**职责**：自定义标题栏——包含品牌区、数据/游戏视图切换、通知铃铛与消息浮层、窗口最小化/最大化/关闭按钮，并挂载消息抽屉与关闭确认框。拆成**品牌区**与**右侧区**两块，以便整页推移时品牌区随页面走、右侧区固定不动。
**导出**：`CustomTitlebar`、`TitlebarBrand`、`TitlebarControls`、`TitlebarControlsProps`
**主要依赖**：`react`（`useState/useEffect/useRef/useCallback`）、`react-dom`（`createPortal`）、`react-i18next`、`@tauri-apps/api/core`（`invoke`）、`@tauri-apps/api/window`（`getCurrentWindow`）、`@tauri-apps/api/event`（`listen`）、`@/components/ui/app-icon`（`MinimizeIcon`、`MaximizeIcon`、`RestoreIcon`、`CloseIcon`、`BellIcon`）、`@/components/app-info-drawer`、`@/components/close-confirm-dialog`、`@/utils/messageStore`（`getMessages`、`getUnreadCount`、`hasUrgentUnread`、`subscribeMessages`、`AppMessage`）、`@/components/message-card`、`@/utils/configService`（`getConfig`）、`@/utils/trayService`（`isTrayAvailable`）、`@/stores/launcherMode`（`getLauncherMode`、`setLauncherMode`、`subscribeLauncherMode`、`LauncherViewMode`）、`@/stores/launcherGame`（`getActiveGame`、`subscribeActiveGame`、`getGameSwitchSeq`、`getGameSwitchDirection`、`LauncherGame`）、`@/utils/platform`（`isWindowsPlatform`）、`@/utils/logger`、`@/components/ui/toggle-group`（`ToggleGroup`、`ToggleGroupItem`）、`@/hooks/useSwitchTransition`

**为什么拆两块**：切游戏走**整页推移**（旧页与新页同时在场）。标题栏若整条渲染两份，会出现**重复的窗口控制按钮**；若整条只渲染一份，品牌区（游戏名）又不会跟着页面被推走。所以：品牌区随页面走（两页各一份，`brandOnly`），右侧区（铃铛 + 窗口三键）固定在右上角（只一份，`controlsOnly`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `TitlebarBrand` | custom-titlebar.tsx:54 | 品牌区：应用图标 + 游戏标题（Segoe UI；名称水平中轴与图标对齐，下方右对齐显示加粗小字 `APP_CODENAME`，Segoe Print 手写体 + 华法琳主色调渐变，绝对定位不抬高名称行）+ **三态**视图切换（数据/游戏/森空岛）。props `game?: LauncherGame`（传了就钉死在那个游戏上，整页推移时旧页要显示旧游戏名；不传则跟随 store）。游戏名换游戏时经 `useSwitchTransition` 播一小段位移（只动 transform，不动 opacity——后者会让元素成为 backdrop root，毁掉自身与后代的玻璃） |
| `TitlebarControls` | custom-titlebar.tsx:226 | 右侧区：通知铃铛（含未读角标）+ 消息浮层（`createPortal(document.body)`）+ 窗口三键（**仅桌面渲染，`isMobileApp()` 时隐藏**——Android/iOS 没有窗口化概念，应用生命周期由系统管理）+ `<AppInfoDrawer>` + `<CloseConfirmDialog>`。**只渲染一份**。props `minimal?: boolean`（默认 `false`）：为 `true` 时隐藏 `BackgroundTasksButton`、消息铃铛与新消息浮层（custom-titlebar.tsx:393/395/414），保留窗口三键与关闭确认框，供 OOBE 等无主界面上下文的窗口使用 |
| `CustomTitlebar` | custom-titlebar.tsx:366 | 组合两者。props `game?`（钉住游戏）、`brandOnly?`（只渲染品牌区）、`controlsOnly?`（只渲染右侧区）、`className?`（外层 class）。`controlsOnly` 时不渲染 pl-5 左内边距与拖拽伸展条：右侧区贴右只占自身宽度，否则整宽的 drag region 会盖住页面层品牌区（模式拨杆点不动） |
| 局部状态 | — | `TitlebarBrand`：`viewMode`、`followedGame`、`gameSwitch`（`{seq, direction}`）；`TitlebarControls`：`isMaximized`、`infoOpen`、`unreadCount`、`hasUrgent`、`showCloseConfirm`、`trayAvailable`（默认 `true`，由 `isTrayAvailable()` 回填）、`newMessage`、`flyoutOpen`（默认 `true`）；refs：`seenMessageIds`（已展示过的消息 id Set，初始为启动时队列内全部 id）、`flyoutTimer` |
| `modeItems` / `activeIndex` / `prevIndex` | custom-titlebar.tsx | 视图拨杆的三项（数据/游戏/森空岛）、当前下标、**上一格下标**。后两者分别写进 CSS 变量 `--toggle-index` / `--toggle-from`；`prevIndex` 来自 store 的 `getPreviousLauncherMode()`（不能是组件 ref，原因见备注） |
| 消息订阅 effect | — | `subscribeMessages`：仅在队首是**从未展示过的新消息**（`seenMessageIds` 中不存在）时弹出浮层并记录其 id；由于用 Set 判断「新增」，删除队首消息露出旧消息不会重复弹浮层。消息一律 5 秒后自动收起（2026-11 起消息里不再有需要常驻盯着的进度条目——长任务进度已迁到 `BackgroundTasksButton` 的任务面板）；浮层只保存消息 **id**，每次 store 变更都按 id 从 `getMessages()` 回填最新对象；若当前正在展示的消息已被从队列移除，则立即收起浮层；同时刷新 `unreadCount`、`hasUrgent` |
| 定时器清理 effect | custom-titlebar.tsx:90-95 | 卸载时 `clearTimeout(flyoutTimer.current)` |
| 视图模式订阅 effect | custom-titlebar.tsx:97-101 | `subscribeLauncherMode(() => setViewMode(getLauncherMode()))` |
| 当前游戏订阅 effect | custom-titlebar.tsx:103-113 | `subscribeActiveGame(() => { setActiveGame(getActiveGame()); setGameSwitch({seq, direction}) })`——游戏切换（左侧悬浮栏 / 操作面板）后标题栏标题跟着换成当前游戏，并记下**本次切换的序号与方向**（`getGameSwitchSeq()` / `getGameSwitchDirection()`），供标题名的推入动画使用（只看 `activeGame` 分不出「刚切过」与「本来就是这个游戏」） |
| 标题推入动画 | custom-titlebar.tsx:64-71 | `useSwitchTransition(gameSwitch.seq, gameSwitch.direction)` → `titleRef`；切游戏时游戏名从切换方向的反侧滑入落位（只动 transform，不动 opacity——后者会让元素成为 backdrop root，毁掉自身与后代的玻璃） |
| 原生关闭请求 effect | custom-titlebar.tsx | 监听 `window-close-requested` 并打开确认框；清理异步注册的监听器 |
| 托盘可用性 effect | custom-titlebar.tsx | `isTrayAvailable()` → `setTrayAvailable`；托盘不可用时关闭确认框隐藏「最小化到托盘」 |
| `checkMaximizedState` | custom-titlebar.tsx:122-130 | `async`：`getCurrentWindow().isMaximized()` → `setIsMaximized`，异常记 `logger.error(..., "Titlebar")` |
| 窗口事件 effect | custom-titlebar.tsx:132-150 | 先执行一次 `checkMaximizedState()`，再 `listen("tauri://resize")`（138 行）与 `listen("tauri://move")`（142 行）触发重新检查，清理时调用两个 `UnlistenFn` |
| `handleMinimize` | custom-titlebar.tsx:152-158 | `await invoke("minimize_window")` |
| `handleMaximize` | custom-titlebar.tsx:160-167 | `await invoke("toggle_maximize_window")`，100ms 后再 `checkMaximizedState()` 同步图标 |
| `handleClose` | custom-titlebar.tsx | 每次点击关闭按钮时读取最新 `close_action`，避免设置页修改后使用过期状态；`"ask"` → 打开确认框；`"minimize_to_tray"` 且托盘可用时调用 `minimize_to_tray`；其余情况调用 `app_quit` |
| `handleConfirmClose` | custom-titlebar.tsx | `(action: "close" \| "minimize_to_tray")`：`minimize_to_tray` 且托盘可用时 `invoke("minimize_to_tray")`，其余情况一律 `invoke("app_quit")`；记住选择由 `CloseConfirmDialog` 写入配置 |
| 渲染块 | custom-titlebar.tsx:205-343 | `titlebar-shell h-11`（**不再挂 `lg-sheet` 实底**，数据模式由布局层的 `.frost-main` 渐变磨砂负责底部过渡，游戏模式不铺磨砂层；拖动区用 `data-tauri-drag-region="deep"`，可点击元素由 Tauri `drag.js` 自动排除，需要禁止拖动的容器才写 `data-tauri-drag-region="false"`）：品牌区（`/app-icon.png` 链扣标 18×18 + 标题，`viewMode === "game"` 显示 `launcher.game_group_${activeGame}`（**跟着当前选中的游戏走**，切游戏时由 `titleRef` 的 WAAPI 动画滑入），否则 `ENDPROTOCOL`）→ `ToggleGroup` 视图切换（234-258，值 `"data"` / `"game"`，写入 `setLauncherMode`）→ 弹性占位 → 铃铛按钮（261-276，未读角标 `99+` 截断，`hasUrgent` 用 `bg-danger`）→ 新消息浮层（278-294，`createPortal(document.body)` + `fixed right-12 top-10 z-[10005]`，内嵌 `MessageCard compact`）→ 窗口三键（296-330）→ `<AppInfoDrawer>`（334）与 `<CloseConfirmDialog>`（335-340） |

**备注**：
- **`data-guide` 锚点**：标题栏视图切换 `ToggleGroup` 带 `data-guide="view-switch"`（custom-titlebar.tsx:184），供主界面蒙版引导 `AppGuide` 定位。
- **invoke 命令**：`minimize_window`（custom-titlebar.tsx:154）、`toggle_maximize_window`（162）、`minimize_to_tray`（179、191）、`app_quit`（173、181、193）。
- **listen 事件**：`tauri://resize`、`tauri://move`、`window-close-requested`（原生窗口关闭且配置为询问时）。
- 其它事件源：`subscribeMessages`、`subscribeLauncherMode`、`subscribeActiveGame`（均为前端 store 回调，非 Tauri event）。
- 层级：标题栏 `titlebar-shell`；**消息浮层经 portal 渲染到 `document.body`、`fixed` + `z-[10005]`，高于任何 modal/抽屉/全屏遮罩（modal backdrop `z-[100]`~`z-[300]`、快选菜单 `z-[9999]`、取色器 `z-[10001]`），保证打开弹窗时依然可见**；抽屉 `z-[200]/[210]`（在 `AppInfoDrawer` 内）。
- i18n key：`launcher.game_group_endfield` / `launcher.game_group_arknights`（游戏模式下按当前游戏取值）、`launcher.mode_data`、`launcher.mode_game`、`launcher.mode_skland`、`launcher.view_mode_aria`。
- **视图拨杆是三态**（数据 / 游戏 / 森空岛）：项由 `modeItems` 算出，「游戏」只在 Windows 出现、「森空岛」全平台出现；项数经 CSS 变量 `--toggle-items` 传给样式，拨杆宽度与 `translateX(下标 × 100%)` 全靠它（见 `globals.css` 的 `.titlebar-mode-toggle::before`）。
- ⚠️ **拨杆的惯性动画依赖两个外部状态，都不能退回组件内部**：
  1. `--toggle-from`（动画起点）取 `getPreviousLauncherMode()` —— 切模式会重建整个布局分支，组件内的 ref/state 在重建后是初值，`from` 会等于 `to`，动画就变成「原地播放」，观感是**加速度/惯性没了**；
  2. `ToggleGroup` 的 `key` 取 `getModeSwitchSeq()` —— 三个布局分支的根节点结构一致，React 会复用标题栏子树，不换 key 就不会重建 `::before`、挂载动画不重放，只靠 `transition` 兜底（自定义属性驱动的 `transform` 过渡在部分 WebView 上不跟手）。
  不能改用 `viewMode` 当 key：那样「切过一次模式后再切游戏」也会重放一次动画，拨杆会凭空滑一下。
- **玻璃材质一律走 `.titlebar-mode-toggle`（globals.css 定义）**：切换胶囊不再写 `bg-default-100/55` / `border-white/20`，玻璃底落在 `::after`（`::before` 被拨杆占用），与控制件 `.lg-control` 共用 `--lg-tint` / `--lg-alpha-control` / `--lg-blur` / `--lg-saturate`，随 theme 一起换深浅。铃铛与窗口三键的 hover 由 `.lg-hoverable` 提供，不再写 `hover:bg-white/10`。
- **窗口三键那组胶囊只写 `lg-regular rounded-xl`，不写 `border border-separator/60`、也不写 `overflow-hidden`**：① 浅色主题下 `--separator` 接近白色，这圈 1px 实线压在任何背景上都是一道硬边高光，与游戏 HUD（左下 banner、操作胶囊）的柔和边缘不是一套语言；② `overflow-hidden` 的裁剪 + `border-radius` + `backdrop-filter` 在 WebView2 上会让圆角裁剪退化、边缘呈台阶状锯齿。去掉裁剪后三个子按钮各自的 `rounded-l-xl` / `rounded-r-xl` 仍让 hover 底色贴合胶囊两端，玻璃层是 `inset:0` + `border-radius: inherit`，形状不受影响。
- 游戏模式切换仅在 Windows 显示；macOS/Linux 通过 `isWindowsPlatform()` 隐藏切换控件，模式 store 也会拒绝切换到游戏模式。
- 关闭确认框文案本身无 i18n key（见 close-confirm-dialog 备注）。

## `src/components/role-select-modal.tsx`
**职责**：多选角色弹窗。展示角色卡片（头像/昵称/等级/服务器），多选确认后把选中的完整角色信息保存到后端。
**导出**：默认导出 `RoleSelectModal`（同文件内还声明了未导出的 `RoleDisplayInfo`）
**主要依赖**：`react`（`useState/useEffect`）、`react-i18next`、`@tauri-apps/api/core`（`invoke`）、`@/components/ui/glass`（`GlassButton`、`GlassCard`、`GlassCheckbox`、`GlassSkeleton`）、`@/components/custom-modal`（`CustomModal`、`CustomModalHeader`、`CustomModalBody`、`CustomModalFooter`）、`@/utils/imageLoader`（`Img`）、`@/utils/logger`

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `RoleDisplayInfo` | role-select-modal.tsx:14 | 接口：`roleId`、`userId`、`serverId`、`nickname`、`level`、`avatarUrl`（文件内本地定义，未导出） |
| `RoleSelectModalProps` | role-select-modal.tsx:23 | 接口：`isOpen`、`onClose`、`roles: RoleDisplayInfo[]`、`cred`、`token`、`userId`（三者透传给后端命令）、`onSuccess()`（保存成功回调） |
| `RoleSelectModal` | role-select-modal.tsx:33 | 默认导出组件，弹窗 `size="xl"`（role-select-modal.tsx:97） |
| 重置 effect | role-select-modal.tsx:47-51 | `isOpen` 变真时 `setSelectedRoles([])` |
| `handleRoleToggle` | role-select-modal.tsx:53 | `(roleId)`：在 `selectedRoles` 中增删（多选） |
| `handleConfirm` | role-select-modal.tsx:61 | `async`：未选中任何角色 → `alert(...)`；否则取 `roles.filter(r => selectedRoles.includes(r.roleId))` 组装明细 → `invoke("save_selected_roles", { cred, token, userId, selectedRoles })` → `onSuccess()` + `onClose()`；`catch` 中 `logger.error(..., "RoleSelect")` 并 `alert`；`finally` 清 `isLoading` |
| 渲染块 | role-select-modal.tsx:96-181 | 空态文案 → `grid grid-cols-2` 角色卡片（`GlassCard isPressable` + `GlassCheckbox` + `Img` 头像（`onError` 回退 `/tauri.svg`，无地址时显示 `GlassSkeleton`）+ 昵称/等级/服务器）→ 底部 `Cancel` / 确认按钮（`isDisabled={selectedRoles.length === 0 \|\| isLoading}`，文案带 `count` 插值） |

**备注**：
- **invoke 命令**：`save_selected_roles`（role-select-modal.tsx:79），参数 `{ cred, token, userId, selectedRoles: RoleDisplayInfo[] }`。无 `listen`。
- i18n key：`role_select.title`、`role_select.no_roles_found`、`role_select.unknown_role`、`role_select.level`、`role_select.server`、`role_select.cancel`、`role_select.confirm_selection`（`count` 插值）。
- 异常：多处使用浏览器原生 `alert()`（role-select-modal.tsx:63、90），与项目其余 `GlassAlertDialog` 风格不一致；成功/失败提示也不走 `messageStore`。

## `src/components/tab-editor-modal.tsx`
**职责**：仪表盘标签页的新建/编辑弹窗。编辑名称、图标（15 选一）、标签 chips、默认角色（从账户列表单选）。
**导出**：`TabEditorModal`
**主要依赖**：`react`（`useState/useEffect`）、`react-i18next`、`@/components/ui/glass`（`GlassButton`、`GlassChip`、`GlassInput`）、`./custom-modal`（`CustomModal`、`CustomModalHeader`、`CustomModalBody`、`CustomModalFooter`）、`@/types/dashboard`（`TAB_ICONS`、`DashboardTab`）、`@/utils/tabIcons`（`getTabIcon`、`getIconLabel`）、`@/utils/accountService`（`getAccounts`、`getSelectedAccount`、`Account`）、`@/components/ui/account-avatar`（`AccountAvatar`）、`morphicons/react`（`MorphIcon`）、`lucide`（`X`、`Check`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `TabEditorModalProps` | tab-editor-modal.tsx:17 | 接口：`isOpen`、`onClose`、`onSave(data)`（`data: { name, icon, tags: string[], defaultRoleId }`）、`initialData?: Pick<DashboardTab, "name" \| "icon" \| "tags" \| "defaultRoleId">`（传了即为编辑模式）、`title?`（自定义标题，覆盖默认） |
| `TabEditorModal` | tab-editor-modal.tsx:25 | 组件主体，弹窗 `size="md"`（tab-editor-modal.tsx:94） |
| 局部状态 | tab-editor-modal.tsx:33-40 | `name`、`selectedIcon`（默认 `"home"`）、`tagInput`、`tags: string[]`、`defaultRoleId`、`accounts: Account[]` |
| 初始化 effect | tab-editor-modal.tsx:42-67 | `isOpen` 变真时重置各字段与 `accounts`，并 `Promise.all([getAccounts(), getSelectedAccount()])`；`defaultRoleId` 取值优先级：`initialData.defaultRoleId`（须存在于账户列表）→ 当前选中账户 → 第一个账户 |
| `handleAddTag` | tab-editor-modal.tsx:69 | 去空白后若不重复则追加进 `tags`，随后清空 `tagInput` |
| `handleRemoveTag` | tab-editor-modal.tsx:77 | 从 `tags` 中删除指定项 |
| `handleSave` | tab-editor-modal.tsx:81 | `name` 为空或 `defaultRoleId` 为空时直接 return；否则 `onSave({ name: name.trim(), icon: selectedIcon, tags, defaultRoleId })` |
| `isEdit` | tab-editor-modal.tsx:91 | `!!initialData`，用于默认标题文案 |
| 渲染块 | tab-editor-modal.tsx:93-243 | 标题（`title ??` 编辑/创建三元文案）→ 名称输入 → 图标 5 列网格（`TAB_ICONS.map`，选中带 primary 描边+发光）→ 标签区（输入框回车或点「添加」，chips 带 `X` 移除按钮）→ 默认角色说明 + 可滚动账户列表（`AccountAvatar` + 昵称 + `Lv.x` + `Check` 勾选）→ 底部 `Cancel` / `Save`（`isDisabled={!name.trim() \|\| !defaultRoleId}`） |

**备注**：
- 无 `invoke` / `listen`；账户数据经 `@/utils/accountService`。
- i18n：**未使用 i18next key**，全部 `i18n.language === "zh"` 三元硬编码（tab-editor-modal.tsx:97-98、104、108、117、150-154、165、190、193-195、232、239）。
- 图标集：`TAB_ICONS`（`src/types/dashboard.ts:46-62`，共 15 项：`home/chart/users/star/heart/bookmark/tag/folder/calendar/bell/settings/account/search/developer/projects`）。
- 异常：`onSave` 字段名为 `defaultRoleId`，但实际取值来自 `getAccounts()` 返回的**账户 id**（tab-editor-modal.tsx:57-62），命名与语义不一致，调用方按账户 id 处理。

## `src/components/tab-selector.tsx`
**职责**：仪表盘主界面（标签页总览）。以卡片网格展示全部标签页，支持搜索、新建、悬停/右键菜单编辑与删除；每张卡片内嵌该标签页的**快照缩略图**（`TabSnapshot`，上次离开时的画面）。
**导出**：`TabSelector`
**主要依赖**：`react`（`useMemo/useState`）、`react-i18next`、`@/components/ui/glass`（`GlassButton`、`GlassChip`、`GlassInput`）、`@/types/dashboard`（`DashboardTab`）、`@/utils/tabIcons`（`getTabIcon`）、`@/components/icons`（`PlusIcon`、`SearchIcon`、`EditIcon`、`TrashIcon`）、`@/components/cards/card-context-menu`（`CardContextMenu`）、`@/components/tab-snapshot`（`TabSnapshot`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `TabSelectorProps` | tab-selector.tsx:10 | 接口：`tabs: DashboardTab[]`、`snapshotPaths?: Record<string, string>`（tabId → 快照 PNG 路径）、`onSelectTab(tabId)`、`onCreateTab()`、`onEditTab(tab)`、`onDeleteTab(tabId)` |
| `TabSelector` | tab-selector.tsx:20 | 组件主体（无受控开关，始终渲染，父级决定显隐） |
| 局部状态 | tab-selector.tsx:29-30 | `searchQuery`；`contextMenu: { x, y, tab } \| null`（右键菜单锚点与目标 tab） |
| `filteredTabs` | tab-selector.tsx:32 | `useMemo([tabs, searchQuery])`：空查询原样返回，否则按 `tab.name` 或任一 `tab.tags`（忽略大小写）匹配 |
| 标题区块 | tab-selector.tsx:45-56 | 「仪表盘」标题 + 副标题文案 |
| 搜索/新建区 | tab-selector.tsx:58-77 | 带 `SearchIcon` 的 `GlassInput` + `New Tab` 主按钮（`onCreateTab`） |
| 空态区 | tab-selector.tsx:79-105 | 区分「搜索无结果」与「还没有标签页」两种文案；后者额外提供「创建第一个标签页」按钮 |
| 网格区 | tab-selector.tsx:107-181 | `sm/lg/xl` 响应式网格。每张 tab 卡片：图标、名称、卡片数、`Role set` 徽章（有 `defaultRoleId` 时）+ tags chips；**卡片中部 `<TabSnapshot path={snapshotPaths?.[tab.id]} iconKey={tab.icon} />`（137-141）展示上次离开时的左上角截图**；hover 显示右上角编辑/删除按钮（`stopPropagation` 后回调）；`onClick` → `onSelectTab(tab.id)`；`onContextMenu` → 记录坐标并打开右键菜单 |
| 右键菜单 | tab-selector.tsx:184-204 | `CardContextMenu` props：`x`、`y`、`items`（`edit` → `onEditTab(tab)`；`delete` → `onDeleteTab(tab.id)`，`danger: true`）、`onClose` |

**备注**：
- 无 `invoke` / `listen` / portal（`CardContextMenu` 自行处理挂载）。
- i18n：未用 i18next key，全部 `i18n.language === "zh"` 三元。
- 右键与悬停按钮行为一致，均只提供「编辑/删除」两项。

## `src/components/tab-snapshot.tsx`
**职责**：仪表盘标签页快照缩略图。显示**上次离开该标签页时**经后端截取的内容区左上角 PNG（截图逻辑在 `utils/tabSnapshotService`，本组件只负责读取本地文件并显示），固定高度顶左裁剪；无快照时渲染虚线占位 + 标签图标。
**导出**：`TabSnapshot`（命名 + 默认）
**主要依赖**：`react`（`useEffect/useState`）、`react-i18next`、`clsx`、`@/components/icons`（`CardIcon`）、`@/utils/imageCacheManager`（`cacheManager.load`）、`@/utils/logger`（`logError`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `TabSnapshotProps` | tab-snapshot.tsx:8 | `path?: string \| null`（快照 PNG 绝对路径）、`iconKey: string`（占位/失败兜底的卡片图标键）、`className?` |
| `FRAME_HEIGHT` | tab-snapshot.tsx:17 | 缩略区固定高度 132px，保证网格卡片对齐 |
| `TabSnapshot` | tab-snapshot.tsx:24-79 | `path` 变化时 `cacheManager.load(path)` 异步取 blob URL；无 `path`/未加载完成 → 虚线框占位（文案「暂无快照，进入后自动记录」按语言切换）；有图 → `object-cover` + `object-position: top left` 展示左上角区域 |

**备注**：
- **invoke 命令**：无直接 `invoke`；经 `cacheManager.load` 间接调用 `read_image_file`（本地路径 → blob URL，带 LRU 缓存）。
- 快照文件名含时间戳（后端策略），路径每次重拍都变化，因此缓存永不陈旧。

## `src/components/screen-color-picker.tsx`
**职责**：Windows 专用全屏取色器。截取整屏像素铺满窗口，鼠标移动时显示 220px 放大镜与实时色值，点击取色、右键或 Esc 取消；macOS/Linux 不展示屏幕吸管入口。
**导出**：默认导出 `ScreenColorPicker`（同文件内有未导出的 `ScreenCaptureResult` 接口与 `MAGNIFIER`/`ZOOM` 常量）
**主要依赖**：`react`（`useCallback/useEffect/useRef/useState`）、`react-dom`（`createPortal`）、`@tauri-apps/api/core`（`invoke`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `ScreenCaptureResult` | screen-color-picker.tsx:5 | 接口：`width`、`height`、`data`（base64 原始像素） |
| `ScreenColorPickerProps` | screen-color-picker.tsx:11 | 接口：`onPick(hex: string)`（取色成功回调，格式 `#rrggbb`）、`onCancel()`（取消回调） |
| `MAGNIFIER` | screen-color-picker.tsx:16 | 常量 `220`，放大镜直径 px |
| `ZOOM` | screen-color-picker.tsx:17 | 常量 `6`，放大倍率 |
| `ScreenColorPicker` | screen-color-picker.tsx:19 | 默认导出组件。refs：`displayRef`（底图 canvas）、`magRef`（放大镜容器）、`magCanvasRef`（放大镜 canvas）、`pointerRef`（准星）、`currentRef`（当前采样坐标） |
| 局部状态 | screen-color-picker.tsx:25-28 | `status: "loading" \| "ready" \| "error"`、`error`、`data: ScreenCaptureResult \| null`、`hoverColor: { hex, r, g, b } \| null` |
| 截屏 effect | screen-color-picker.tsx:30-45 | 挂载时 `invoke<ScreenCaptureResult>("capture_screen")`，成功 `setData`，失败 `setStatus("error")` + `setError`；`cancelled` 标志防竞态 |
| 解码绘制 effect | screen-color-picker.tsx:47-74 | `atob` → `Uint8Array` → `ImageData` → `putImageData` 到 `displayRef` canvas（尺寸取 `data.width/height`），成功后 `setStatus("ready")`，异常转 `error` |
| `handleCancel` | screen-color-picker.tsx:76 | `void invoke("finish_screen_pick")` 后调用 `onCancel()` |
| `renderMagnifier` | screen-color-picker.tsx:81 | `(sx, sy)`：把采样坐标换算为屏幕坐标并定位准星；`getImageData(1×1)` 取色写入 `hoverColor`（`toHex` 内联）；按 `MAGNIFIER/ZOOM` 绘制放大区并画中心十字；当放大镜碰到窗口右/下边界（`off = 18` 偏移，116-120 行）自动翻到指针另一侧 |
| `handleMove` | screen-color-picker.tsx:150 | 鼠标移动：仅 `status === "ready"` 时换算 `sx/sy`，存入 `currentRef` 并刷新放大镜 |
| 键盘 effect | screen-color-picker.tsx:165-191 | `window` `keydown`：`Escape` → `handleCancel`；方向键（`dirs` 映射 ±1 像素）微调采样点并 `preventDefault`；卸载移除监听 |
| `handlePick` | screen-color-picker.tsx:193 | 左键点击：`stopPropagation()`（避免被底层弹窗的点击外部关闭逻辑误关，见 195 行注释），坐标钳制到画布范围内 `getImageData` 取色，`void invoke("finish_screen_pick")` 后 `onPick("#rrggbb")` |
| 渲染/portal | screen-color-picker.tsx:221-303 | `createPortal(..., document.body)`，根容器 `fixed inset-0 z-[10000] cursor-crosshair`，绑定 `onMouseMove` / `onMouseDown` / `onContextMenu`（右键取消）。内部：全屏底图 canvas（232-238）→ 放大镜圆形容器（240-253，初始 `-9999`）→ 准星圆点（255-267）→ 底部色值信息条（269-291，含色块 + `HEX` + `rgb(r, g, b)` + 状态提示文案，`z-[10001]`）→ 错误态 `Close` 按钮（293-300） |

**备注**：
- **invoke 命令**：`capture_screen`（screen-color-picker.tsx:32，返回 `{width,height,data}`）、`finish_screen_pick`（77、215）。无 `listen`。
- 层级：根 `z-[10000]`，信息条/关闭按钮 `z-[10001]`。
- 无 i18n（提示文案硬编码英文：screen-color-picker.tsx:286-288）。
- 取色结果始终为小写 `#rrggbb`（`toString(16)`），显示时才 `toUpperCase()`。
- 原生截图依赖 Win32 GDI；Linux/macOS 不挂载此组件，其后端命令返回明确的 Windows-only 错误。

## `src/components/check-status.tsx`
**职责**：「正在检测…」的进行中提示。解决的核心问题是**结论式空态冒充进度**：拉取游戏角色与验证抽卡授权都要串鹰角接口，慢的时候十几秒。原先这段等待里界面要么只剩一个不停转的圆环，要么直接显示「暂无可绑定的游戏角色」这种已经结束的结论 —— 用户会以为流程走完了或卡死了，于是关掉重来。这个组件把三件事摆明：正在做什么（文案）、已经等了多久（每秒推进的秒数）、以及「还在继续」（秒数在动）。
**导出**：`CheckStatus`、`CheckStatusProps`、`CheckScope`。
**主要依赖**：`react-i18next`（`useTranslation`）、`@/components/ui/glass`（`GlassSpinner`）、`@/hooks/useElapsedSeconds`、`@/lib/utils`（`cn`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `CheckScope` | check-status.tsx:22 | `"roles" \| "u8"`：两个作用域共用同一套呈现，只换文案前缀（`roles` = 检测可绑定游戏角色；`u8` = 验证抽卡授权） |
| `KEY_PREFIX`（私有） | check-status.tsx:25 | 作用域 → i18n 键前缀：`settings.account.roles_checking` / `settings.account.u8_checking`；`_elapsed` / `_slow` / `_hint` 由前缀派生 |
| `CheckStatusProps` | check-status.tsx:30 | `active`（false 时返回 `null`）、`scope`、`slowAfterSeconds?`（默认 8）、`className?` |
| `CheckStatus` | check-status.tsx:39 | 渲染 `GlassSpinner` + 一行文案：0 秒用 `{prefix}`，之后用 `{prefix}_elapsed`（带 `{{seconds}}`），超过 `slowAfterSeconds` 换成 `{prefix}_slow` 并把颜色从 `text-muted` 改为 `text-warning-text`。`title` 取 `{prefix}_hint`，`aria-live="polite"`，文案 `truncate` 以适应窄屏 |

**备注**：
- 秒数来自 `useElapsedSeconds(active)`：每秒一次 `setSeconds`，组件卸载或 `active` 变 false 时定时器被清理。
- 状态提示不是错误：默认色 `muted`，慢时才转 `warning`，不用 `danger`，避免看起来像已经失败了。
- 角色检测的慢阈值用 10 秒（客户端两次调用叠加：绑定列表 + 每个角色详情），抽卡授权用默认 8 秒。
- 使用点：`src/pages/account.tsx` —— 角色选择步骤的检测态（`scope="roles"`）、账号卡片展开区拉角色（`scope="roles"`）、`GameRoleRow` 与授权步骤的角色行（`scope="u8"`）。

## `src/components/simple-pagination.tsx`
**职责**：统一分页控件（液态玻璃风格）。按页数生成页码序列（含首尾省略号），并提供前后翻页与「跳至指定页」输入框。
**导出**：`SimplePagination`
**主要依赖**：`@/lib/cn`（`cn`）、`morphicons/react`（`MorphIcon`）、`lucide`（`ChevronLeft`、`ChevronRight`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `SimplePaginationProps` | simple-pagination.tsx:5 | 接口：`total`（总页数）、`page`（当前页，1 基）、`onChange(page)`、`siblingsCount?`（当前页左右保留页数，见备注）、`showControls?`（是否显示前后翻页按钮，默认 `true`） |
| `SimplePagination` | simple-pagination.tsx:16 | 组件主体。`total < 1` 时返回 `null`（simple-pagination.tsx:23） |
| 页码序列构建 | simple-pagination.tsx:25-51 | `pages: Array<number \| "ellipsis-start" \| "ellipsis-end">`；`total <= 7` 全列；`page <= 3` → `1,2,3,4,…,last`；`page >= total-2` → `1,…,last-3..last`；否则 `1,…,page-1,page,page+1,…,last`。内部辅助 `range(start,end)`（simple-pagination.tsx:29） |
| `itemClass` | simple-pagination.tsx:53 | `(active) => cn(...)`：`h-8 min-w-8 rounded-xl` 玻璃底 + hover 缩放，`active` 时 primary 描边/底/粗体 |
| 渲染 | simple-pagination.tsx:63-126 | `<nav aria-label="Pagination">`：可选上一页按钮（`page===1` 禁用并降透明，66-74）→ 页码/省略号序列（76-95，当前页带 `aria-current="page"`）→ 跳页输入框（96-113，`type="number"`，仅 `Enter` 生效且校验 `1..last`，随后清空输入）→ 可选下一页按钮（114-124） |

**备注**：
- 无 `invoke` / `listen` / portal / i18n。
- **固定行为**：省略号阈值写死为 7（`total <= 7` 全展示；边界各保留 4 页；中间保留 `page±1`），不受 props 影响。
- 异常：`siblingsCount` 在接口中声明（simple-pagination.tsx:9）但在解构处被注释掉（simple-pagination.tsx:20），传入后**完全无效**；跳页输入框始终渲染，不受 `showControls` 控制。

## `src/components/dashboard-fab.tsx`
**职责**：仪表盘右下角悬浮球（FAB）。展开后提供「添加卡片」与「进入/退出编辑模式」两个快捷操作。
**导出**：`DashboardFAB`
**主要依赖**：`react`（`useState/useEffect`）、`react-dom`（`createPortal`）、`react-i18next`、`morphicons/react`（`MorphIcon`）、`lucide`（`Plus`、`X`、`Pencil`、`Check`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `DashboardFABProps` | dashboard-fab.tsx:7 | 接口：`onAddCard()`、`onToggleEdit()`、`isEditMode` |
| `DashboardFAB` | dashboard-fab.tsx:13 | 组件主体。内部状态 `isExpanded`（dashboard-fab.tsx:19） |
| 自动展开 effect | dashboard-fab.tsx:21-23 | `isEditMode` 为真时强制 `setIsExpanded(true)` |
| 展开动作区 | dashboard-fab.tsx:27-53 | 绝对定位在主按钮上方（`bottom-16 right-0` 纵向堆叠，`animate-fade-in`）：①「Add Card」（`MorphIcon Plus`，调 `onAddCard`）②「Edit Mode / Exit Edit」（`Pencil`/`Check` 图标随 `isEditMode` 切换，调 `onToggleEdit`） |
| 主按钮 | dashboard-fab.tsx:55-64 | `h-14 w-14` 圆形玻璃按钮，`aria-label="FAB toggle"`；展开时旋转 90°，图标在 `Plus`/`X` 间切换 |
| 渲染/portal | dashboard-fab.tsx:25-67 | `createPortal(..., document.body)`，外层 `fixed right-4 z-50 lg:right-6 lg:bottom-6 [bottom:calc(5rem+var(--safe-area-bottom))]`。**窄屏抬到悬浮导航胶囊上方** —— 胶囊高 62px（图标 18px + 文字 10px 竖排 + `p-1.5` 上下 + 边框）加底部留白与安全区，FAB 的 56px 圆钮压上去会盖住胶囊右端的入口，导航在移动端就点不到了。移动端取 `5.5rem`（Android 模拟器实测与胶囊间距 18dp），桌面端用 `bottom-6`（底部导航只在窄屏渲染） |

**备注**：
- 无 `invoke` / `listen`。
- i18n key：`dashboard.add_card_button`、`dashboard.edit_mode`、`dashboard.exit_edit`（均带 `|| 英文兜底`）。
- 层级 `z-50`；展开态不自动收起（仅由主按钮或进入编辑模式切换）。
- ⚠️ **右下角的「让位规则」**：桌面端布局里的浮动菜单按钮已撤除（改由底部导航条的「更多」入口承担），现在右下角只剩这个 FAB。**页面内其它右下角悬浮控件必须让开它**（详见 `pages_core.md` 的 DATA MODE 说明与 `pages_game_data.md` 抽卡页分类胶囊）。

## `src/components/navbar.tsx`
**职责**：顶部导航栏。提供 GitHub 链接、主题/语言切换、搜索框、赞助按钮，并在窄屏折叠为汉堡菜单。
**导出**：`Navbar`
**主要依赖**：`react`（`useState`）、`react-i18next`、`@/components/ui/glass`（`GlassButton`、`GlassKbd`、`GlassLink`）、`@/config/site`（`siteConfig`）、`@/components/theme-switch`（`ThemeSwitch`）、`@/components/language-switch`（`LanguageSwitch`）、`@/components/icons`（`GithubIcon`、`HeartIcon`、`SearchIcon`）、`morphicons/react`（`MorphIcon`）、`lucide`（`Menu`、`X`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `Navbar` | navbar.tsx:18 | 组件主体，无 props。状态 `isMenuOpen`（navbar.tsx:19） |
| `searchInput` | navbar.tsx:22 | 内部 JSX 变量（非导出组件）：`glass-field` 搜索框，含 `SearchIcon`、`type="search"` 输入（placeholder 用 `common.search`）、右侧 `GlassKbd`（`⌘K`，仅 `lg` 及以上显示，`hidden lg:inline-flex`） |
| 导航容器 | navbar.tsx:38-39 | `<nav className="sticky top-0 z-40 ... glass-surface">` + `<header className="... h-16 max-w-[1280px] ...">` |
| 桌面操作区 | navbar.tsx:40-62 | GitHub `GlassLink`（`siteConfig.links.github`，新标签打开）→ `ThemeSwitch` → `LanguageSwitch` → 搜索框（`hidden lg:flex`）→ 赞助按钮（`hidden md:flex`，`window.open(siteConfig.links.sponsor, "_blank")`） |
| 窄屏操作区 | navbar.tsx:64-83 | GitHub / 主题 / 语言 + 汉堡按钮（`aria-expanded={isMenuOpen}`，`MorphIcon` 在 `Menu`/`X` 间切换） |
| 折叠菜单 | navbar.tsx:86-90 | `isMenuOpen` 时在 `sm` 以下展开一行，内放同一个 `searchInput` |

**备注**：
- 无 `invoke` / `listen` / portal。
- i18n key：`common.search`、`common.sponsor`。
- 搜索框为**纯展示**：无 `value`/`onChange`，输入内容不被读取，`⌘K` 仅为视觉提示。

## `src/components/message-card.tsx`
**职责**：消息卡片（`AppMessage` 的渲染单元）。按类型着色，支持未读态、进度条/进行中转圈、相对时间、可选操作按钮与关闭按钮；用于消息抽屉与标题栏浮层。
**导出**：`MessageCard`（同文件另有未导出的 `TYPE_STYLES`、`resolveType`、`TypeIcon`、`timeAgo`）
**主要依赖**：`react`（`useState`）、`react-i18next`、`@/lib/cn`（`cn`）、`@/utils/messageStore`（`AppMessage` 类型、`removeMessage`、`markRead`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `VisualType` | message-card.tsx:7 | 类型 `"info" \| "warn" \| "urgent"` |
| `TYPE_STYLES` | message-card.tsx:9 | `VisualType → { icon, card, cardRead }` 的 Tailwind 类映射（info=蓝 / warn=黄 / urgent=红，分别区分未读描边+底色与已读弱化色） |
| `resolveType` | message-card.tsx:27 | 原始 `type` 归一化：`"warn"`/`"error"` → `warn`，`"urgent"` → `urgent`，其余 → `info` |
| `TypeIcon` | message-card.tsx:33 | `(type) => JSX`，7×7 圆角图标底 + 按类型切换的内联 SVG（info 圆圈 i / warn 三角 / urgent 填充三角 !） |
| `timeAgo` | message-card.tsx:63 | `(ts, t) => string`，按 `Date.now() - ts` 分段返回 `messages.just_now` / `minutes_ago` / `hours_ago` / `days_ago`（均带 `count` 插值） |
| `MessageCard` | message-card.tsx:75 | 导出组件。Props：`msg: AppMessage`（必填）、`compact?: boolean`（默认 `false`；`true` 时去边框背景、正文默认收起并显示展开/收起按钮）、`onOpen?: () => void`（点击回调，优先于自动已读）。内部状态：`loadingAction`（message-card.tsx:87，正在执行的 action label）、`bodyExpanded`（message-card.tsx:88，初值 `!compact`） |
| 根容器 | message-card.tsx:106-119 | 先按注册表解析动作（`resolveMessageAction`）：`onClick` 优先、其次 `actionId` 查注册表，**解析失败的动作用于旧存量消息，直接不渲染**；`actions.length > 0` 时 `cursor-default`（禁止整卡点击标记已读），否则 `cursor-pointer`；`compact` 无边框，非 compact 按 `read` 切换 `cardRead` / `ring-1 card`。点击逻辑：`onOpen` 存在则调用，否则 `!msg.read && actions.length === 0` 时 `markRead(msg.id)` |
| 正文区 | message-card.tsx:106-152 | 标题（未读加粗）→ `body`：`msg.bodyMarkdown === true` 时用 `@/components/plugin-readme` 的 `PluginReadme` 渲染 Markdown（链接走应用内浏览器），否则 `whitespace-pre-line break-words` 纯文本（长路径等无空格串强制换行，避免溢出）；`bodyExpanded` 控制 → compact 下的展开/收起按钮（113-126，`stopPropagation`）→ `progress === -1` 时转圈 + `messages.working`（127-134）→ `progress >= 0` 时进度条 + 百分比（135-145，宽度 `clamp(0,100)`）→ `timeAgo` 时间戳（146） |
| 操作按钮区 | message-card.tsx:148-181 | 解析成功的动作逐个渲染：`variant` 支持 `primary`/`secondary`/`danger`（默认 `primary`）；点击 `stopPropagation` → `setLoadingAction(label)` → `Promise.resolve(handler()).finally(clear)`；加载中禁用并显示 `loadingLabel ?? messages.loading` |
| 关闭按钮 | message-card.tsx:184-198 | `msg.dismissable !== false` 时显示，hover 淡入，点击 `stopPropagation` 后 `removeMessage(msg.id)`；`aria-label` 为 `messages.dismiss` |

**备注**：
- 无 `invoke` / `listen` / portal。
- **动作不可内联存函数**：消息经 `messageStore.persist()` 写入 `sessionStorage`，`JSON.stringify` 会丢弃 `onClick`，会话恢复后按钮仍在但无处理函数。动作须写可序列化的 `actionId`，实现由 `registerMessageAction()` 注册；`MessageCard` 用 `resolveMessageAction()` 解析，解析不到就不渲染该按钮。
- i18n key：`messages.just_now`、`messages.minutes_ago`、`messages.hours_ago`、`messages.days_ago`、`messages.working`、`messages.expand`、`messages.collapse`、`messages.loading`、`messages.dismiss`。
- `AppMessage` 结构（`src/utils/messageStore.ts`）：`id`、`type`、`title`、`body?`、`timestamp`、`read`、`tag?`、`actions?`、`dismissable?`、`bodyMarkdown?`（`true` 时正文按 Markdown 渲染，当前仅运营公告写入）、`progress?`；`AppMessageAction` 为 `label`、`actionId?`、`onClick?`、`variant?`、`loadingLabel?`。
- `progress` 语义：`-1` = 不确定进度（转圈）、`>=0` = 百分比、`undefined` = 无进度。

---

## `src/components/game-sidebar-rail.tsx`
**职责**：游戏界面（dashboard 游戏模式）右侧的官方社媒栏。形态是一根贴右边缘的**常驻条**（只有左侧圆角）：收起时仅一个浮标大小，鼠标靠近右边缘即向左、向上下两侧生长成一列渠道图标，鼠标离开**立即**收起（无关闭按钮、无防抖延迟）；悬停**带二维码**的图标在左侧浮出该渠道二维码，点击用内嵌浏览器打开官方页面。数据来自启动器 `get_sidebar` 接口（由 `layouts/dashboard.tsx` 传入）。
**导出**：`GameSidebarRail`、`GameSidebarRailProps`
**主要依赖**：`react`（`useState/useEffect/useRef/useCallback/useMemo`）、`react-dom`（`createPortal`）、`react-i18next`、`morphicons/react`（`MorphIcon`）、`lucide`（`Share2`、`Headset`）、`@/stores/inAppBrowser`（`openInAppBrowser`）、`@/utils/launcherService`（仅 `SidebarItem` 类型）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `PROXIMITY_PX` / `VERTICAL_PAD_PX` / `RAIL_HOVER_PAD` / `FLYOUT_ESTIMATE_HEIGHT` | game-sidebar-rail.tsx:10/12/14/16 | 展开触发：距右边缘 110px 内、且在常驻条上下 56px 竖向带内；命中判定对条矩形外扩 6px（跨过与浮层之间的缝隙）；浮层估算高度 250px（夹在视口内）。**没有任何防抖定时器**，离开即收起 |
| `HIDDEN_MEDIA` | game-sidebar-rail.tsx:21 | 不展示的 `media` 集合，当前只有 `SklandTool`（`DisplayType_GRID`，一组森空岛工具链接、无二维码） |
| `ICON_BY_MEDIA` | game-sidebar-rail.tsx:29 | `media → public/assets/icons/sidebar/*.svg` 的映射（7 个社媒条目；`CS` 不在表内，改走 `Headset`） |
| `iconFor` | game-sidebar-rail.tsx:39 | `(item) => string \| null`，未识别的 `media` 返回 null（按钮退化为文字缩写） |
| `FlyoutAnchor` | game-sidebar-rail.tsx:45 | 二维码浮层的视口定位 `{ right, bottom }` |
| `GameSidebarRailProps` | game-sidebar-rail.tsx:50 | `items: SidebarItem[]` |
| `GameSidebarRail` | game-sidebar-rail.tsx:75 | 组件主体。状态 `expanded`、`hoveredIndex`、`flyout`；refs `expandedRef`、`railRef`（常驻条）、`flyoutRef`（二维码浮层，参与命中判定） |
| `visibleItems` | game-sidebar-rail.tsx:85-92 | `useMemo` 过滤掉 `HIDDEN_MEDIA` 与 `DisplayType_GRID` 的条目。用 `useMemo` 是因为 `handleItemEnter` 依赖它——每次渲染新建数组会让回调每帧重建 |
| `expand` / `collapse` | game-sidebar-rail.tsx:95/101 | 幂等切换（各自先比对 `expandedRef`）；`collapse` 同时清空 `hoveredIndex` 与 `flyout` |
| 几何命中 effect | game-sidebar-rail.tsx:109-152 | 监听 window `mousemove`，**每次实时量** `railRef` / `flyoutRef` 矩形：命中任一（条含 6px 外扩）即保持展开；否则若在右边缘 + 竖向带内则展开，都不满足则**立即收起**。不挂 DOM 事件、不用定时器，所以回缩无延迟，动画途中也不会读到过期矩形。**触屏（`useIsTouchPrimary()`）直接 return，不注册 mousemove** —— 触摸设备上没有 mousemove，这根栏会永远收着（只露出一个 32px 的浮标，7 个渠道图标全被裁掉），等于在手机上完全无法访问官方社媒入口 |
| `handleItemEnter` | game-sidebar-rail.tsx:155-178 | 按悬停项的**视口矩形**算浮层位置（`right = innerWidth - rect.left + 8`，`bottom` 夹在视口内），并记录 `hoveredIndex`。**没有二维码的条目直接 `setFlyout(null)`，不弹浮层**——实测方舟官服 7 个条目里只有抖音有 `qr_url`，森空岛 / 微博 / B站 / TapTap / 小红书 / 客服都只有跳转链接，浮层里没有可展示的东西。列表项**没有** `onMouseLeave`：换项靠新项的 enter 覆盖，离开条靠几何收起，浮标额外用 `onMouseEnter` 清掉 `hoveredIndex`（否则停在分隔线/内边距上会残留上一张二维码） |
| `cell` | game-sidebar-rail.tsx:190 | 收起 `h-8 w-8`、展开 `h-9 w-9`：图标与内边距同步变大，条子向左生长 |
| 常驻条本体 | game-sidebar-rail.tsx:194-289 | portal 到 body，外层 `fixed right-0 top-1/2 z-30 -translate-y-1/2`；本体 `rounded-l-2xl overflow-hidden lg-media-chip`（**不写 `border` 宽度类**：边缘只由玻璃层 `--lg-edge-layers` 的柔光带承担），收起 `p-1`、展开 `p-1.5`。`overflow-hidden` 在这里保留 —— 它裁的是 `grid-template-rows` 展开/收起的内层，不是圆角玻璃层（那组裁剪退化只在「裁玻璃宿主自身圆角」时出现） |
| 图标列 | game-sidebar-rail.tsx:207-276 | `grid-template-rows: 0fr → 1fr` 做高度动画（内层 `min-h-0` + 外层裁剪），opacity 同步换内容；按钮 `h-[22px] w-[22px]` 图标统一尺寸；`jump_url` 为空（如微信公众号）时不可点击并在 title 追加「仅支持扫码」；末尾分隔线随高度一起被裁掉。**触屏上点击行为不同**：第一次点 = 显示二维码（没有悬停，浮层不会自动出现）、第二次点同一个图标 = 打开网页；没有二维码的条目直接打开 |
| 浮标按钮 | game-sidebar-rail.tsx:277-294 | 常驻在条的底端、`MorphIcon Share2 size=15`；无关闭按钮，点击仅作手动切换。**触屏放大到 44×44**（`isTouch ? "h-11 w-11" : "h-8 w-8"`）—— 它是这根栏唯一的入口，32px 在手指上太难点 |
| 二维码浮层 | game-sidebar-rail.tsx:299-334 | **单独 portal 到 body**（不能挂在常驻条里：既会被 `overflow-hidden` 裁掉，也会因常驻条带 `transform` 而使 `position: fixed` 退化为相对该祖先定位）；`pointer-events-none` 纯展示层，保持展开的能力由上面的几何命中提供；**渲染条件带 `hoveredItem?.qr_url`**（无二维码不渲染）。`qr_url` 图片 `h-36 w-36` 白底，加载失败时隐藏图片 |

**备注**：
- 无 `invoke` / `listen`。两处 `createPortal(..., document.body)`，外层 `z-30`（低于 `InAppBrowser` 的 `z-[400]`，浏览器打开时整条栏被覆盖）。
- 整层在收起态为 `pointer-events-none`，不遮挡标题栏右上角的窗口控制按钮。
- i18n key：`launcher.sidebar.title`、`launcher.sidebar.open_hint`、`launcher.sidebar.scan_only`（均带中文兜底）。
- 二维码图片直接用官方 CDN 地址（`pic.url`），加载失败时隐藏图片，不做本地缓存。

---

## `src/components/game-switch-rail.tsx`
**职责**：游戏界面（dashboard 游戏模式）左侧的**游戏切换栏**：一根贴左边缘的常驻条，收起时只有一条窄把手，鼠标靠近左边缘即向右、向上下两侧生长成两枚游戏图标（终末地 / 明日方舟），鼠标离开立即收起。选中项带同轮廓的选中环，点击即切换 `launcherGame` store——标题栏标题、操作面板与该游戏的安装路径/渠道/DX11 配置随之整套换掉。
**导出**：`GameSwitchRail`
**主要依赖**：`react`（`useState/useEffect/useRef/useCallback`）、`react-dom`（`createPortal`）、`react-i18next`、`@/utils/launcherService`（`readGameInstallPath`）、`@/stores/launcherGame`（`ALL_GAMES`、`getActiveGame`、`setActiveGame`、`subscribeActiveGame`、`LauncherGame`）、**`@/hooks/useMediaQuery`（`useIsTouchPrimary`）**

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `PROXIMITY_PX` / `PANEL_HOVER_PAD` / `VERTICAL_BAND_PX` / `TITLEBAR_SAFE_PX` | game-switch-rail.tsx:14/16/18/20 | 展开触发：距左边缘 110px 内、且指针在视口中线上下 150px 的竖向带内（避开标题栏，窗口再矮也不误弹）；命中判定对面板矩形外扩 10px（跨过图标与边缘之间的空隙） |
| `CELL_PX` / `GAP_PX` / `PAD_PX` / `RAIL_WIDTH` / `RAIL_HEIGHT` / `HANDLE_WIDTH` / `HANDLE_HEIGHT` | game-switch-rail.tsx:23-30 | 展开量：图标 48px、间距 10px、内边距 10px → 条子 68×126；收起态为 10×56 的窄把手 |
| `GAME_ICON` | game-switch-rail.tsx:33-36 | 每个游戏的图标（`public/games/endfield.png`、`public/games/arknights.png`） |
| `SQUIRCLE_CLIP` | game-switch-rail.tsx:48-49 | 超椭圆轮廓 `clip-path`（72 段百分比折线）。用百分比而非 CSS `path()`——`path()` 里的长度都是 px、不随元素缩放，按 100×100 画的 path 套到 48px 盒子上只会露出左上角一小块 |
| `GameSwitchRail` | game-switch-rail.tsx:67 | 组件主体。状态 `expanded`、`game`（当前选中的游戏）；refs `expandedRef`、`panelRef`（展开后的面板，参与命中判定） |
| 游戏订阅 effect | game-switch-rail.tsx:74 | `subscribeActiveGame(() => setGame(getActiveGame()))` |
| `expand` / `collapse` | game-switch-rail.tsx:76-86 | 幂等切换（各自先比对 `expandedRef`） |
| 几何命中 effect | game-switch-rail.tsx:88-116 | 监听 window `mousemove`，**每次实时量** `panelRef` 矩形：命中面板（含 10px 外扩）即保持展开；否则若在左边缘 + 竖向带内则展开，都不满足则立即收起。**触屏（`useIsTouchPrimary()`）直接 return，不注册 mousemove** —— 触摸设备上没有 mousemove，条子会永远收着（只露出一条 10px 的窄把手，48px 的图标全被裁掉），等于「切不了游戏」 |
| 常驻条本体 | game-switch-rail.tsx:134-140 | portal 到 body，外层 `fixed left-0 top-1/2 z-30 -translate-y-1/2`，收起态 `pointer-events-none`；本体 `rounded-r-2xl lg-media-chip`（**不写 `border` 宽度类**：边缘只由玻璃层 `--lg-edge-layers` 的柔光带承担，见 globals.css「边缘只走柔光带」），宽度/高度同时进退 |
| 收起态把手 | game-switch-rail.tsx:132-160 | 桌面上只是「这里能拉出来」的暗示（`pointer-events-none` 的纯展示 span）。**触屏上必须可点**（否则整条栏在手机上毫无作用），所以触屏时渲染成一个真实的 `<button>`（`aria-expanded` + 点击展开/收起） |
| 图标列 | game-switch-rail.tsx:143-208 | 挂 `inert={!expanded}`（收起时既不收指针也不进 Tab 序列）；每项 `48×48`，选中环与图标共用 `SQUIRCLE_CLIP`；图标整体 `scale(0.9)` 让选中环露成一圈；未选中降饱和（`opacity-70 grayscale-[0.7]`），悬停恢复；已安装的游戏在角上带一个绿色圆点（`readGameInstallPath` 非空） |

**备注**：
- 无 `invoke` / `listen`（只读写 localStorage 的 `launcher_game`）。
- 一处 `createPortal(..., document.body)`，外层 `z-30`（低于 `InAppBrowser` 的 `z-[400]`）。
- i18n key：`launcher.select_game_title`（组标签）、`launcher.game_group_endfield` / `launcher.game_group_arknights`（按钮文案，与标题栏同源）、`launcher.game_not_configured_hint`（未配置游戏的 title 追加提示）。
- 竖向带判定刻意不用「相对当前矩形 ±150px」，而是相对**视口中线**——条子与中线同心，窗口再矮也不会因为条子贴近标题栏而误展开。

---

## `src/components/game-background-video.tsx`
**职责**：游戏界面的全屏背景视频（`<video autoPlay loop muted playsInline object-cover>`），并接上「回到前台自动恢复播放」的分级兜底逻辑（含管线僵死时的元素重建）。
**导出**：`GameBackgroundVideo`（命名 + 默认）；类型 `GameBackgroundVideoProps`；模块内常量 `MAX_REBUILDS`
**主要依赖**：`react`（useCallback/useRef/useState）、`@/hooks/useResumeVideoOnForeground`

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `GameBackgroundVideoProps`（接口） | game-background-video.tsx:4-7 | `src: string`——后端 `get_background_image` 下发的 `video_url` |
| `MAX_REBUILDS` | game-background-video.tsx:16 | 同一 `src` 上最多重建 2 次元素（即最多 3 个节点）。防止视频源本身不可播时探针反复判定僵死、每两秒闪一次的无限抖动 |
| `GameBackgroundVideo` | game-background-video.tsx:36-75 | 持有 `videoRef`，用 `key={src#generation}` 标记元素代数，调 `useResumeVideoOnForeground(videoRef, src, { requestRebuild, elementKey: generation })`，渲染背景 `<video>` |

**备注**：
- **为什么单独抽组件**：`layouts/dashboard.tsx` 的 `pages.map` 里是每次渲染现算的 JSX 片段，没有地方放 `useRef` / `useEffect`；恢复播放必须拿到真实元素引用，只能由组件承接。
- **`generation` 重建机制**：切走窗口再切回来最顽固的故障是「`paused === false`、`currentTime` 在走，但画面冻在最后一帧」——解码/合成管线僵死，`play()` 和 `load()` 都救不回来，只有换掉 DOM 节点能修。hook 判定僵死后调 `requestRebuild`，本组件把 `generation` 加一，`key` 变化逼 React 卸载旧节点、挂新 `<video>`。这正是用户手动「切到图片模式再切回视频」所做的事，这里自动化了。
- **重建计数是 `{src, count}` 元组而非独立 state**：换成独立 state + effect 重置，会在换 `src` 时先渲染一帧旧代数、再由 effect 补一次归零，白重建两次。派生写法（`rebuilds.src === src ? count : 0`）当次渲染就已是第 0 代。
- `muted` + `playsInline` 是自动播放的前提（有声自动播放在任何现代浏览器都会被拦），`loop` 让短片循环成持续背景。
- 暂停成因与分级恢复策略见 [entry_and_app.md](entry_and_app.md) 的 `useResumeVideoOnForeground`；引擎侧根治见 `src-tauri/src/lib.rs` 的 `WEBVIEW2_BROWSER_ARGS`。

---

## `src/components/game-background-overlay.tsx`
**职责**：插件游戏页左上官方叠加层（游戏 logo + 版本主题大字 + 「版本热点」活动入口按钮）。把叠加图与按钮放进同一个 2560×1440 参考舞台，按与 CSS `background-size: cover` 相同的缩放居中矩阵整体变换，保证任意窗口宽高比下与背景图/16:9 `object-cover` 视频背景像素级对齐。
**导出**：`GameBackgroundOverlay`；常量 `OVERLAY_FRAME_WIDTH`、`OVERLAY_FRAME_HEIGHT`、`FEATURED_ICON_LEFT`、`FEATURED_ICON_TOP`、`FEATURED_ICON_HEIGHT`；函数 `computeOverlayCoverScale`；类型 `GameBackgroundOverlayProps`
**主要依赖**：`react`（useEffect/useRef/useState）、`react-i18next`（`useTranslation`）、`@/plugins/types`（`PluginGameFeaturedEvent`）、`@/stores/inAppBrowser`（`openInAppBrowser`）、`@/utils/logger`

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `OVERLAY_FRAME_WIDTH` / `OVERLAY_FRAME_HEIGHT` | game-background-overlay.tsx:8-9 | 参考画布尺寸 `2560` / `1440`（与 HYP `theme` 原图一致） |
| `FEATURED_ICON_LEFT` / `TOP` / `HEIGHT` | game-background-overlay.tsx:16-18 | 「版本热点」按钮在参考画布上的坐标与高度：`256` / `596` / `80`，取自 HoYoPlay/Collapse `GameEventButtonPosition.Default`（Left+Top，Margin(256,596,0,0)，宽按比例自适应） |
| `computeOverlayCoverScale` | game-background-overlay.tsx:21-30 | 纯函数：`max(width / 2560, height / 1440)`，非法尺寸回退 `1` |
| `GameBackgroundOverlayProps`（接口） | game-background-overlay.tsx:32-35 | `overlayUrl?: string \| null`、`featuredEvent?: PluginGameFeaturedEvent \| null` |
| `GameBackgroundOverlay` | game-background-overlay.tsx:46-160 | `ResizeObserver` 监听容器尺寸计算 cover 缩放，舞台 `left:50%;top:50%;transform:translate(-50%,-50%) scale(s)`；`overlay` 以 `<img>` 铺满舞台，按钮绝对定位在 `(256,596)`、高 `80`、正常图 `h-full w-auto` 占位、悬停图绝对定位叠放淡入（按钮整体 `group-hover:scale-[1.03]`），点击 `jump_url` 非空时 `openInAppBrowser(jump_url)`。根节点 `pointer-events-none absolute inset-0 z-20 overflow-hidden`，仅按钮 `pointer-events-auto`（不遮挡标题栏拖拽与背景切换器点击）；图片加载失败记入 `failedUrls` 并 `logger.warn` 后隐藏对应元素；两者都无有效 URL 时返回 `null` |

---

## `src/components/game-page.tsx`
**职责**：游戏模式下的**「一页」**——某个游戏（终末地 / 明日方舟）的完整内容层（右侧官方社媒栏 + 截图图库（终末地 OCR 版 / 明日方舟按账号子目录版）+ 底部横幅公告盒 + 操作面板）。切游戏走**整页推移**（旧页与新页同时在场、各自被推走），所以每一页必须持有自己的数据，不能共用一份 state。
**导出**：`GamePageContent`、`EMPTY_PAGE_DATA`、`fetchPageData`、`getCachedPageData`、`prefetchOtherGame`；类型 `GamePageData`、`GamePageProps`
**主要依赖**：`react`、`@/utils/launcherService`（`getNoticeContent`、`getBackgroundImage`、`readGameChannel`、类型 `BannerItem`/`SidebarItem`）、`@/stores/launcherGame`（`LauncherGame`）、`@/stores/inAppBrowser`（`openInAppBrowser`）、`@/components/game-action-panel`、`@/components/game-sidebar-rail`、`@/components/endfield-screenshot-gallery`、`@/components/arknights-screenshot-gallery`、`@/components/game-bulletin-modal`（`GameBulletinModal`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `GamePageData`（接口） | game-page.tsx:47-57 | 一个游戏的页面数据：`background`（`{image_url, video_url, overlay_url?}`）、`banners`、`announcements`、`sidebars`、`featured_event?`（`PluginGameFeaturedEvent`，插件「版本热点」） |
| `EMPTY_PAGE_DATA` | game-page.tsx:60-66 | 空数据（还没拉到、或拉取失败），`featured_event: null` |
| `pageCache` | game-page.tsx:69 | **模块级**缓存：按游戏存一份，跨切换保留。切回去时不用重新拉 |
| `inflight` | game-page.tsx:72 | 正在进行的拉取，避免同一游戏并发拉两次 |
| `getCachedPageData` | game-page.tsx:75 | 读缓存（无则 `undefined`） |
| `fetchPageData` | game-page.tsx:84 | 拉某游戏的数据并写入缓存（插件游戏透传 `data.featured_event ?? null`，内置游戏 `featured_event: null`）；已在拉或已拉到直接返回（**切换动画不能等网络**） |
| `prefetchOtherGames` / `prefetchOtherGame` | game-page.tsx:136 / 145 | 预取其他游戏的数据：第一次切过去时不用等网络，推移动画立刻就能播 |
| `GamePageContent` | game-page.tsx:182 | 页面内容层。props `game`、`data`。内部自持横幅轮播状态（`bannerIndex`/`bannerHovered`/`bannerDir`/`outgoingBanner`/`bannerPrevRef`）——**每页独立**，推移时两页各转各的；右侧公告区只展示启动器公告（`data.announcements` 分类 Tab + 列表，点击走 `openInAppBrowser`），底部左下角不再混入游戏内公告。终末地与明日方舟页在右侧「公告新闻资讯」分类 Tab 行右端常驻游戏内公告图标按钮（`createMorphIcon(Megaphone)`，`supportsGameBulletin(game)` 判定挂载，插件游戏不显示；分类 Tab 横向滚动、图标 `shrink-0` 固定在最右端；分类为空时 Tab 行与图标仍保留），点击设置 `bulletinOpen=true` 打开 `GameBulletinModal`。横幅多于 1 张时悬停浮现**翻页键**：左右渐变箭头（`createMorphIcon(ChevronLeft/Right)`——lucide 包导出的是图标节点数组不是组件，直接 JSX 渲染会报 "got: array"，必须经 morph 封装）+ 底部页点（当前页加宽高亮），手动翻页直接 `setBannerIndex`，复用 URL 判据的「推动」动画 |

**备注**：
- **横幅与启动器公告均接 `openInAppBrowser`**：横幅 `<img>` 点 `banners[bannerIndex].jump_url`；启动器公告行点 `item.jump_url` 走 `openInAppBrowser`。游戏内官方公告网页只由右侧公告分类 Tab 行右端的公告图标打开 `GameBulletinModal`。横幅 `jump_url` 空串表示纯展示，此时不发请求。两者都带 `cursor-pointer`，**样式与行为必须一起搬**——`b631ce1` 把这套标记从 `layouts/dashboard.tsx` 搬进本文件时只搬了 `cursor-pointer`、漏掉了两个 `onClick`，于是横幅和公告行都「看起来能点、点下去毫无反应」，内置浏览器打不开。
- **数据必须先于动画到位**：后端拉公告/背景要走 HTTP，耗时不可控。所以切游戏时先看缓存：有就直接开始推移；没有就等拉完再推（等的时候旧页还留在原地，用户看到的是「新页推上来」，而不是「旧页没了、新页一片空白」）。
- **横幅「推动」动画的判据用 URL 而不是下标**：换游戏时整组横幅被换掉，下标可能没变（两个游戏都从第 0 张开始）但内容全变了，只看下标会漏掉这种情况，新旧横幅会硬碰硬地闪一下。离场图存**对象** `{url, index}` 而不是下标——旧横幅已不在新列表里，按下标回查会取到新游戏的第一条（错的图）。
- 页面层**不含背景**：背景由 `layouts/dashboard.tsx` 的页面层统一渲染，避免两层背景互相穿插。

---

## `src/components/game-bulletin-modal.tsx`
**职责**：官方**游戏内公告网页**弹窗（终末地 + 明日方舟共用）——不自建列表/详情数据请求，直接在 Modal 内嵌官方页面（终末地 `https://ef-webview.hypergryph.com/page/game_bulletin`、明日方舟 `https://ak-webview.hypergryph.com/gameBulletin`），利用官方 WVSDK iframe 桥（明日方舟为降级模式）接管关闭与外链，外层容器去掉玻璃底色使其像浮在窗口上的 Modal。
**导出**：`GameBulletinModal`、`supportsGameBulletin(game)`（`endfield`/`arknights` 为 true，插件游戏无官方页面，游戏页据此隐藏入口）
**主要依赖**：`react`、`react-i18next`、`lucide` + `@/components/morph-icon`（`createMorphIcon`）、`@/components/ui/modal`（`GlassModal` 共享框架）、`@/components/ui/spinner`（`GlassSpinner`）、`@/stores/inAppBrowser`（`openInAppBrowser`）、`@/utils/launcherService`（`readGameChannel`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `GameBulletinModal` | game-bulletin-modal.tsx | props `{ isOpen, onClose, game }`。基于 `GlassModal`（与 `CustomModal` 同一框架：portal、`lg-scrim` 遮罩外点关闭、Escape 监听、`lg-float-in` 动画）。`Dialog` 用 `before:!content-none` 去掉 `lg-regular::before` 玻璃层并去阴影边框，`Container size="full"` 内层宽度 `min(96vw, calc(88dvh * 16 / 9), 1520px)` 固定 16:9。按 `game` 分两种就绪模式：`bridge`（终末地，postMessage 桥判定）/ `load`（明日方舟，iframe `onLoad` 判定） |
| 官方 iframe URL | game-bulletin-modal.tsx | 终末地：`platform=Windows`、`channel/subChannel`（B 服 `2`，其余 `1`）、`server=1`、`lang`（B 服 `zh-cn`，其余按 UI 语言 `zh-cn`/`en-us`）；明日方舟：`target=Windows`（页面内部在 `platform=Windows && channel=2` 时自行把列表接口 target 派生为 `BilibiliWindows`）、`platform=Windows`、`channel/subChannel`（`arknights_bilibili` 为 `2`，`arknights` 为 `1`）、`lang`。两游戏均附 `hg_iframe=1`、`hg_parent_origin=<encodeURIComponent(window.location.origin)>`（必须等于父页面真实 origin，WVSDK 用它校验 `postMessage` 来源与回包 origin）。AK 公告列表/详情为公开接口，`u8_token` 不传不影响浏览（仅问卷/外链类公告拼 token 用） |
| WVSDK 父窗口桥 `message` 监听 | game-bulletin-modal.tsx | 仅处理 `event.source === iframe.contentWindow` 且 `event.origin === "https://ef-webview.hypergryph.com"` 的 JSON 消息：`close`（官方右上角关闭按钮、iframe 内 Escape、手柄 B 键触发 `WebView.close()`）→ 调 `onClose()`；`syncInfo`（带 `callbackId`，**必须回包 `{ list: string[] }`**，缺失会触发页面 `o.list.reduce` 异常分支）→ 标记本次尝试收到 `syncInfo` 并回本地已读 cid 列表；`ready` → **仅当收到过 `syncInfo` 才视为真就绪**（收起加载胶囊并显示 iframe），否则视为官方 `networkError` 分支的假 `ready` 进入自动重试；`readBulletin` → 记录已读 `{cid, version}` 到父窗口 `localStorage`；`openExternalBrowser` / `openMiniWebView` → 校验 `http(s)` 后 `openInAppBrowser(url)`；带 `callbackId` 的非 `syncInfo` 桥调用统一回 `{status:0,errorCode:0}` |
| 已读持久化 `buildReadList` / `addReadCid` | game-bulletin-modal.tsx | 官方 Windows 平台不写 iframe 自身 localStorage，已读完全依赖宿主桥：父窗口 `localStorage` 键 `endprotocol.game_bulletin.read_history` 存 `Record<cid, {v: version, ts: unix秒}>`（自动迁移旧键 `endprotocol.game_bulletin.read_cids` 字符串数组，`v=-1` 首次同步线上 version）。`syncInfo` 回包 `{list: string[]}` 由 `buildReadList` 生成：对齐官方 `endfield-bulletin-read-history` 规则，30 天未再出现的条目清理过期、线上 `version` 高于本地 `v` 时视为未读（重新显示 `BREAKING NEWS` / 分类橙钻红点），其余有效 cid 字符串放入 `list`（官方 `i.reduce` 据此建 `history[cid]=true`）。`readBulletin`（`payload.cid`/`payload.version`）立即写入并持久化，跨应用重启保留 |
| 骨架加载与交叉淡入 | game-bulletin-modal.tsx | `ready=false` 时显示与官方 `.HW7qtE` 面板同轮廓（宽 90.42%、高 83.33%、圆角 12px 深色底）的骨架屏：顶部 `.task-progress-indeterminate` 不定进度条 + Tab/列表/正文脉冲占位（错峰 `animationDelay`），中央叠 `lg-media-chip` 深色玻璃状态胶囊（`GlassSpinner` + 文案；`attempt>1` 显示 `retrying` 带 `{{count}}/{{max}}`）；真 `ready` 后 iframe 与骨架用 `duration-500 ease-out` 交叉淡入淡出（骨架常驻，隐藏时 `opacity-0` + `pointer-events-none`） |
| 假 `ready` 自动重试与手动重试 | game-bulletin-modal.tsx | 官方 `At(aggregate)` 5s 超时/失败或 `syncInfo` 失败会跳过 `syncInfo` 直接发 `ready` 并渲染「通讯异常」。组件在 iframe `opacity-0` 期间拦截假 `ready`，最多 3 次自动重试（退避 `600*(n-1)` ms，通过修改 `key`/`#ep_seq` hash 重挂 iframe 但 URL query 不变）；每次挂载另有 15s 无就绪看门狗；每次打开先以 `fetch(..., {mode:'no-cors', cache:'no-store'})` 预热（终末地预热 `game-hub.hypergryph.com`，明日方舟预热 `ak-webview.hypergryph.com/gameBulletin`；iframe 本身由 `isOpen` 条件挂载，重开自然新建，无需额外 bump `reloadSeq`）。3 次仍失败才展示 `load_failed` 胶囊与「重试」按钮（`manualRetry` 重置计数并立即重挂 iframe），任何时刻胶囊上都有关闭按钮 |
| 明日方舟降级模式（`load`） | game-bulletin-modal.tsx | AK 页面不发就绪信号（未调用 `SC.ready`），就绪判定用 iframe `onLoad` + 400ms 缓冲后淡入；已读记录由页面自己写 iframe origin 的 localStorage（`cid → {readAt, updatedAt}`），WebView2 用户数据目录跨重启保留，父窗口不参与 `syncInfo`。**关闭按钮接管**：主窗口 WebView 设了官方游戏客户端 UA（含 `HGWebPC`，见后端 `HG_GAME_CLIENT_USER_AGENT`，lib.rs `create_main_window`），页面据此判定宿主为游戏客户端走 WVSDK，配合 `hg_iframe=1` 把自带关闭按钮/Escape/外链以 `{type:"close"/"openExternalBrowser", payload:{url}}` postMessage 给父窗口——`close` → `onClose()`，`openExternalBrowser`/`openMiniWebView` → 校验 `http(s)` 后 `openInAppBrowser(url)`（`openGameScheme` 的 `uniwebview://` 是游戏客户端内部动作，忽略）。若主窗口 UA 不含 `hgwebpc`，页面视为浏览器环境，这些全是 no-op（关闭按钮点击无效果、链接退化为 `window.open`）。带 `callbackId` 的消息统一回 `{status:0,errorCode:0}` |

**备注**：
- 终末地官方页 `html/body` 无背景色（仅 PlayStation 设 `#191919`），主体 `.HW7qtE` 面板按 `1rem = 160 * min(w/1920, h/1080)` 缩放，16:9 iframe 内两侧与上下天然透明，因此浮在启动器窗口上无需注入跨域 CSS。
- 明日方舟官方页自带整页深色背景与自身布局（活动/系统/泰拉记事社三分区 + 问卷/链接/封面四种正文形态），抓包与源码核对要点：列表接口 `GET /api/game/bulletinList?target=<Windows|BilibiliWindows>`（页面内部按 `platform=Windows && channel=2` 派生）、详情 `GET /api/game/bulletin/:cid`，均公开无鉴权；`popup.popupList/defaultPopup` 控制置顶弹窗，`list[].category`（1=活动 2=系统 4=泰拉记事社）、`sticky`、`updatedAt` 驱动列表与红点。
- 无 `invoke` / Tauri 事件；i18n 使用 `launcher.bulletin.{title,loading,retrying,close,open_bulletin,load_failed,retry}`。


## `src/components/endfield-screenshot-gallery.tsx`
**职责**：终末地游戏模式中的截图图库。**入口按钮渲染在右上角「渠道指示」下方**（由 `game-action-panel.tsx` 通过 `@/stores/screenshotGallery` 请求打开）；支持按修改时间倒序浏览本机 `Pictures/ENDFIELD` 截图、原图预览与键盘切换、确认后删除、刷新列表及打开目录。**截图用户识别（OCR）由用户显式开启，默认关闭**；开启时才下载 PP-OCRv5 模型并对每张截图识别 UID/昵称，按 UID 建索引并允许按用户筛选。筛选显示名**一律优先使用已添加森空岛账户 API 返回的角色昵称**，无匹配账户时才回退到 OCR 识别值。索引按文件名、修改时间与大小持久化在本机 `localStorage`，图片内容不会上传。仅 `game === "endfield"` 时挂载。
**导出**：`EndfieldScreenshotGallery`
**打开状态**：`isOpen` 是 `@/stores/screenshotGallery` 的 `useSyncExternalStore` 派生值，**组件内不再另存一份 state**——两份状态会让「关闭」被 store 通知里的「打开」立刻盖回去（表现为「点一次关不掉，必须点两次」）。拉数据由 `wasOpenRef` 边沿检测在「刚变成打开」时触发一次。
**主要依赖**：`@/utils/screenshotGalleryService`（截图与 OCR IPC）、`@/utils/screenshotGalleryOcr`（OCR 开关 + UID 索引缓存）、`@/stores/screenshotGallery`（打开状态唯一数据源，与入口按钮通信用）、`@/utils/accountService`（已添加账户及 API 角色名）、`@/utils/imageLoader`（`Img` 懒加载本地原图）、`@tauri-apps/plugin-opener`（打开截图目录）、`GlassAlertDialog`/`GlassButton`/`GlassChip`/`GlassMeter`/`GlassSelect`/`GlassSwitch`/`GlassTooltip`、`MorphIcon`、`react-i18next`。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `formatFileSize` / `readableError` | endfield-screenshot-gallery.tsx | 文件大小格式化与可读错误消息 |
| `ALL_USERS` | endfield-screenshot-gallery.tsx | 筛选下拉「全部用户」的哨兵值（`GlassSelect` 只接受字符串值） |
| `GalleryUser` | endfield-screenshot-gallery.tsx | 筛选选项：`{ uid, nickname, screenshotCount, fromAccount }` |
| `EndfieldScreenshotGallery` | endfield-screenshot-gallery.tsx | 独立 portal 到 `document.body`；图库外壳用 `lg-scrim` 遮罩 + `lg-regular` 玻璃（与其他模态同一材质），不再用 `bg-black/90` 黑板；支持点击预览空白区或按 Escape 返回、方向键切换预览、预览缩放动画、确认删除。覆盖层 `z-[120]`，删除确认 `z-[300]` |
| `loadGallery` | 组件内部 | 带请求序号保护的刷新逻辑；`enabled` 参数决定是否触发 OCR 索引（关闭时只回填本地缓存）；失败显示错误与重试入口，不把错误伪装成空列表 |
| `handleToggleOcr` | 组件内部 | 切换并持久化 OCR 开关；开启→立即下载模型并开始识别；**关闭→只叫停后续分块（`cancelScreenshotOcrIndex`），保留已识别结果与内存索引**，不回读缓存、不删缓存 |
| `OcrStatusLine` | endfield-screenshot-gallery.tsx | **单行内联**的识别状态：张数 + 细进度条 + 百分比，渲染在**筛选下拉框右侧**（不再占下方独立一行）。空闲时返回 `null`，由工具栏里的弹性空隙吸收宽度。三种状态：下载模型（旋转图标 + 进度条 + 百分比/字节）、正在识别（张数 + 进度条 + 百分比）、出错（警告图标 + 截断文案，`title` 显示完整错误） |
| `computeScreenshotOcrPending` | screenshotGalleryOcr.ts | 判定哪些截图还需要扫描。**打开识别开关前**先调用它：全部命中缓存时直接回填索引、**不进入忙碌态**——否则状态条会亮一帧再熄灭，观感就是「切换开关时进度条闪一下」 |
| `loadApiUidNames` | 组件内部 | 把已添加账户的角色昵称**与头像**映射到 `roleId` **与** `bindingUid` 两个键；终末地角色优先，避免被明日方舟的 `Name#1309` 抢先覆盖。明日方舟角色没有头像（空串），下拉自动落首字兜底 |
| `userOptions` / `filterOptions` | 组件内部 | 以 OCR UID 分组计数；API 角色昵称优先，否则取该 UID 的 OCR 昵称，都没有则显示「未识别用户」。`filterOptions` 渲染成 `icon: SelectAvatar`（API 头像 / 首字纯色兜底）+ `{昵称, UID}` + `hint: 张数` 的下拉行 |
| `visibleScreenshots` | 组件内部 | 按当前筛选 UID 过滤；预览键盘切换遵循当前筛选结果 |

**备注**：
- IPC：`get_endfield_screenshots` / `delete_endfield_screenshot` / `initialize_ocr` / `recognize_endfield_screenshot`，统一经 `screenshotGalleryService` 封装；监听 `ocr-model-download-progress` 显示模型/字典下载进度；本地图片使用现有 `Img` 缓存和懒加载路径。
- **同时上报后台任务中心**：`indexScreenshots` 在开始批量识别时 `beginTask({kind: "ocr-index"})`，模型下载阶段按字节推进、识别阶段按张数推进，取消回调走 `cancelScreenshotOcrIndex()`；结束后 `finishTask`。这样关掉图库 / 切到别的页面也能在标题栏看到识别进度。
- **OCR 默认关闭**：开关持久化在 `ConfigService` 的 `screenshot_ocr_enabled`，缺省为 `false`。关闭时不调用 `initialize_ocr`、不下载模型、不跑推理，只读本地索引缓存。
- **关闭识别不丢索引**：关闭只停止「继续扫」，已识别的条目留在 state 与 `localStorage` 里，筛选照常可用；重新开启时只补扫新增/变更的图。原先关闭会 `clearScreenshotOcrIndex()` + 清空 state，等于「关一下再开要整批重扫」。
- **布局**：标题下方副标题一行承载四类信息，按优先级取一条：未添加账户告警 → 识别关闭提示 → 当前筛选张数 → 「已识别 N 个用户，共 M 张截图」。四者都是单行 `truncate`，换文字不改变高度。

- **工具栏（单行 `h-12`）**：`[筛选框][识别状态][开关]`。筛选框定宽 `w-72 min-w-0 max-w-full`——`GlassSelect` 的弹出菜单与触发器同宽，早期 `flex-1 max-w-[32rem]` 会把菜单也铺成 32rem 一条横幅；收窄后头像 + 昵称 + UID + 张数刚好一行，长昵称 `truncate` 省略。识别进度**内联在筛选框右侧**（不再占下方独立一行），开关由 `ml-auto` 压到最右端，识别状态出现/消失时开关位置不变。筛选行带 `icon: <SelectAvatar src={avatarUrl} name={avatarName}/>`（本地账户显示 API 头像，未匹配账户显示昵称/UID 首字纯色圆底），张数放 `hint`。

- ⚠️ **不要在工具栏与网格之间再加独立提示行**：曾用一条固定 `h-8` 的提示槽放「开启后可筛选 / 未添加账户」，本意是防切换时抖动，但它在「已开启识别且有账户」时没有任何内容，工具栏下方就永远挂着一条空带。这些提示现已并入副标题（同样单行、同样不改变高度），空带随之消失。卡片内的用户 Chip 位固定 `h-5`，识别前留空、识别后填内容，卡片高度不变。
- 识别由 Rust `ort` + CPU ONNX Runtime 执行，**先只裁左下角页脚**（大部分截图一次命中），页脚取不到 UID 才回退整图；模型与字典首次下载后校验 SHA-256 并复用 Session。截图不上传。
- 后端只从当前 Windows 用户 `%USERPROFILE%\Pictures\ENDFIELD` 枚举常见图片扩展名；删除只接受单个图片文件名，并校验目标仍在该目录内。不存在的目录表现为空图库。
- 删除前会明确提示「永久删除、无法撤销」；目录打开由 `revealItemInDir` 执行。图库入口按钮仍是 `lg-media-chip`（压在游戏画面上），图库内部的头部按钮改用应用主界面的 `lg-control` 语言。文案位于 `launcher.screenshots.*`（中/英文）。
- ⚠️ **缩略图卡片用 `.lg-material-flat`，不是 `.lg-material`**：截图数量随目录增长、网格不分页也不虚拟化（`visibleScreenshots.map` 有多少渲染多少），每张卡若都挂 `backdrop-filter` 就是一层常驻的合成层；而这些卡 16:10 的主体已被 `object-cover` 封面图铺满，壁纸只在圆角处漏出几像素 —— 模糊在这里既看不出效果，又全额付合成成本。判断依据是**实例数**而非「内容层不许模糊」，与 feed 卡片同一条规则，见 [types_locales_styles.md](types_locales_styles.md) 的 `.lg-material-flat` 行。
- ⚠️ **缩略图删除键不用 `lg-control`**：它同样带 `backdrop-filter`，且「一卡一键」照样无上限；`opacity-0` 只是不可见，不保证合成器跳过着色层。现用压在图上的实色浮层 `bg-black/60 text-white hover:bg-danger`（媒体层纯色语言，同 `MEDIA_BADGE_CLASS`）。保留 `opacity-0 group-hover:opacity-100` 而**不用** `visibility`，是因为 `visibility` 会连带影响子元素的 `backdrop-filter`，且键盘 `focus-visible:opacity-100` 需要它保持可聚焦。
- **不要用 `<label htmlFor>` 包住 `GlassSwitch`**：Radix Switch 本身是 button，label 会再转发一次点击，表现为「开关点了没反应」。当前用普通容器 + 独立可点标题区。

---

## `src/components/arknights-screenshot-gallery.tsx`
**职责**：明日方舟游戏模式中的截图图库，与终末地图库同一套交互（网格 + 原图预览 + 键盘翻页 + 确认删除 + 打开目录 + 刷新），**但没有 OCR**。截图按账号预先归档：`%USERPROFILE%\Pictures\Arknights_Screenshots` 下的一级子目录名就是游戏账号 id（非昵称），后端按子目录枚举并为每张截图打 `accountId`，前端直接用它做筛选与展示。**入口按钮与终末地共用**（`game-action-panel.tsx` 里同一颗按钮对 `endfield`/`arknights` 均渲染），打开状态共用 `@/stores/screenshotGallery`（同一时刻只挂载其中一个图库，互不冲突）。仅 `game === "arknights"` 时挂载。
**导出**：`ArknightsScreenshotGallery`
**主要依赖**：`@/utils/arknightsScreenshotService`（截图 IPC）、`@/stores/screenshotGallery`（打开状态唯一数据源）、`@/utils/accountService`（已添加账户及 API 角色名，仅展示用）、`@/utils/imageLoader`（`Img` 懒加载本地原图）、`@tauri-apps/plugin-opener`（打开截图目录）、`GlassAlertDialog`/`GlassButton`/`GlassChip`/`GlassSelect`/`GlassTooltip`、`MorphIcon`、`react-i18next`。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `ALL_ACCOUNTS` | arknights-screenshot-gallery.tsx | 筛选下拉「全部账号」的哨兵值（`GlassSelect` 只接受字符串值） |
| `loadApiAccountNames` | 组件内部 | 把已添加森空岛账户的角色昵称映射到 `roleId` 与 `bindingUid` 两个键；明日方舟角色优先。**匹配不到就原样显示账号 id**，不猜名字 |
| `accountOptions` | 组件内部 | 以 `gallery.accounts`（后端按账号 id 排序）为基础聚合下拉行：`icon: SelectAvatar`（本地账户头像，明日方舟角色无头像则首字纯色兜底；未匹配账户取账号 id 首字）+ `{昵称（可缺）, 账号 id}`，张数放 `hint`；有 API 昵称的账号排前面。「全部账号」行用 `Images` 图标做前缀。筛选框定宽 `w-72`（弹出菜单与触发器同宽，避免铺成整条横幅） |
| `visibleScreenshots` | 组件内部 | 按当前筛选账号 id 过滤；预览键盘切换遵循当前筛选结果 |
| `subtitle` | 组件内部 | 标题副标题一行：筛选中显示张数，否则「N 个账号，共 M 张截图」 |
| `accountLabel` | 组件内部 | 账号 id → 展示名（API 昵称优先） |

**备注**：
- IPC：`get_arknights_screenshots` / `delete_arknights_screenshot`，统一经 `arknightsScreenshotService` 封装；图片仍走 `Img` 缓存懒加载。无 OCR、无模型下载、无后台任务上报。
- 卡片账号 Chip **恒挂载**（有截图必有账号子目录），不存在终末地图库「识别后才长出 Chip」的抖动问题；Chip 颜色 `primary` 表示该账号 id 匹配到了本地已添加账户。
- 后端只认 `Arknights_Screenshots` 的**一级子目录**，根目录散落文件与符号链接忽略；空子目录不计入 `accounts`。删除接受「账号 id + 文件名」两个参数，均校验单路径段并验证规范化路径仍在对应账号目录内。
- 文案位于 `launcher.screenshots.*` 的 `arknights_title` / `arknights_empty_desc` / `all_accounts` / `no_account_screenshots` / `account_summary`（中/英文），其余复用终末地图库的通用文案键。

---

## `src/components/oobe-flow.tsx`
**职责**：首次启动引导（OOBE）的全窗口 5 步流程：欢迎与语言 → 外观（主题模式/主题色） → 连接账户（复用 `AddAccountModal`，允许跳过） → 偏好设置（默认视图/关闭行为/切换账户时刷新） → 完成摘要。样式复用 Liquid Glass 分层（`dashboard-background` / `frost-main` / `dashboard-veil`、`lg-material`、`lg-control`、`lg-inset`、`lg-float-in`）、`TitlebarControls minimal` 窗口三键与 `wide:`/`narrow:` 响应式骨架；完成时写入 OOBE 配置并回调 `onComplete` 进入主界面。
**导出**：`OobeFlowProps`（`oobe-flow.tsx:74-76`）、默认导出 `OobeFlow`（`oobe-flow.tsx:78`）。
**主要依赖**：`react`（useState/useEffect/useRef/useCallback）、`react-i18next`（useTranslation）、`morphicons/react`（`MorphIcon`）、`@/components/ui/glass`（`GlassButton`、`GlassSwitch`、`GlassSpinner`、`GlassCard` 等）、`@/components/ui/account-avatar` / `@/components/ui/account-name-line`、`@/components/add-account-modal`（`AddAccountModal`）、`@/components/custom-titlebar`（`TitlebarControls`）、`@/components/language-switch`（`LanguageSwitch`）、`@/components/settings/settings-layout`（`SettingsDivider`）、`@/utils/configService`（`getConfig`、`setConfig`）、`@/utils/accountService`（`getAccounts`）、`@/utils/theme`（`applyThemeColor`、`applyThemeMode`、`DEFAULT_THEME_COLOR`、`PRESET_COLORS` 及类型）、`@/utils/platform`（`isMobileApp`、`isWindowsPlatform`）、`@/utils/trayService`（`isTrayAvailable`）、`@/stores/launcherMode`（`getLauncherMode`、`hydrateLauncherMode`、`setLauncherMode`、`LauncherViewMode`）、`@/utils/oobe`（`completeOobe`）、`@/utils/logger`、`@tauri-apps/api/event`（`emit`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `STEPS` | oobe-flow.tsx:58-64 | 5 步定义（key `welcome`/`appearance`/`account`/`preferences`/`done` + 图标 `HomeIcon`/`SunIcon`/`AccountIcon`/`SettingsIcon`/`CheckIcon`），驱动左侧步骤栏、进度条与文案 key |
| `isCloseAction` | oobe-flow.tsx:66-68 | 校验关闭行为值（`ask`/`minimize_to_tray`/`close`） |
| `dispatchThemeChange` | oobe-flow.tsx:70-72 | 派发 `window` CustomEvent `"themeChange"`，与设置页/主题开关同步 |
| `OobeFlowProps`（export） | oobe-flow.tsx:74-76 | `{ onComplete: () => void }` |
| `OobeFlow`（default export） | oobe-flow.tsx:78-880 | 引导主组件，见下表状态与渲染分段 |
| 核心状态 | oobe-flow.tsx:82-103 | `step`（当前步骤索引）、`isFinishing`、`themeMode`（默认 `system`）、`themeColor`（默认 `DEFAULT_THEME_COLOR`）、`accounts`/`isAccountsLoading`/`isLoginOpen`、`closeAction`（默认 `ask`）、`trayAvailable`、`viewMode`、`refreshOnSwitch`；派生 `supportsTray = !isMobileApp()`、`supportsLauncher = isWindowsPlatform()` |
| 步骤滚动复位 effect | oobe-flow.tsx:105-107 | `step` 变化时把内容滚动容器滚回顶部 |
| 主题读取 effect | oobe-flow.tsx:109-127 | 读取 `theme_mode`/`theme_color` 初始化外观步骤状态 |
| `loadAccounts` | oobe-flow.tsx:129-138 | 调用 `getAccounts()` 拉取账户列表并更新 loading |
| 账户加载 effect | oobe-flow.tsx:140-142 | 挂载时执行 `loadAccounts()` |
| 偏好读取 effect | oobe-flow.tsx:144-182 | 并行读取 `close_action`、`refresh_on_account_switch`、`isTrayAvailable()`、`hydrateLauncherMode()`；托盘不可用时把 `minimize_to_tray` 归并为 `close` |
| `handleThemeModeChange` | oobe-flow.tsx:194-224 | 写入 `theme_mode` → `emit("theme-changed", mode)` → `#root` 淡出/淡入（0.16s）→ `applyThemeMode` → `dispatchThemeChange()`，与 `appearance-settings.tsx` 行为一致 |
| `handleThemeColorChange` | oobe-flow.tsx:226-262 | `applyThemeColor` + 写入 `theme_color` + `dispatchThemeChange()`，即时预览强调色 |
| `handleFinish` | oobe-flow.tsx:264-301 | 置 `isFinishing`，`await completeOobe()`（异常记录日志）后调用 `onComplete()` |
| `renderWelcome` | oobe-flow.tsx:293-337 | 第 1 步：语言选择行（内嵌 `LanguageSwitch` 下拉框，复用现有语言的 i18n 与 `app.language` 持久化）+ 3 张功能卡片（多账户、每日签到、游戏启动器） |
| `renderAppearance` | oobe-flow.tsx:388-456 | 第 2 步：`system`/`light`/`dark` 三段模式控件 + `PRESET_COLORS` 色板（选中项 `MorphIcon icon={Check}`，自定义色标题回退 `settings.appearance.theme_color_custom`） |
| `renderAccount` | oobe-flow.tsx:458-541 | 第 3 步：加载中 `GlassSpinner`；空态显示登录/跳过；已有账户列表用 `AccountAvatar` + `AccountNameLine` + 勾选标记，并提供继续添加入口；`AddAccountModal` 加号后自动刷新 |
| `renderPreferences` | oobe-flow.tsx:543-619 | 第 4 步：默认视图（数据 / 游戏(仅 Windows) / 森空岛）、关闭行为（询问 / 最小化到托盘(仅托盘可用) / 直接退出，托盘不可用时隐藏并提示）、`GlassSwitch` 控制切换账户时刷新 |
| `renderDone` | oobe-flow.tsx:621-720 | 第 5 步：语言、外观（含主题色圆点）、账户摘要、视图与关闭偏好 4 行汇总 + 提示文案 |
| 桌面标题栏 | oobe-flow.tsx:764 | `titlebar-shell hidden h-11 wide:block`，品牌 + `<TitlebarControls minimal />`（仅窗口三键，隐藏后台任务与消息铃铛） |
| 移动顶栏 | oobe-flow.tsx | `mobile-top-bar hidden narrow:block`，仅品牌区 |
| `AddAccountModal` 挂载 | oobe-flow.tsx:873-879 | `isOpen={isLoginOpen}`，`onAdded` 关闭弹窗后重新 `loadAccounts()` |

**备注**：
- 无 `invoke`、无 `listen`。Tauri `emit`：`theme-changed`（模式切换时，与 `appearance-settings` 同协议）；window 自定义事件：派发 `themeChange`（主题切换后通知全局同步）。
- 配置键（经 `@/utils/configService` 读写）：`oobe_completed`、`oobe_version`、`oobe_completed_at`（完成时由 `completeOobe` 写入）；`app.language`、`theme_mode`、`theme_color`、`close_action`、`refresh_on_account_switch`、`launcher_view_mode`（各步骤即时持久化）。
- i18n 命名空间 `oobe.*`（90 个叶子 key）：步骤标题/描述/导航、欢迎语言与功能卡、账户空态/计数/提示、偏好、完成摘要与按钮（`oobe.actions.start/next/finish`），主界面蒙版引导 `oobe.guide.*`（步骤计数/跳过/返回/下一步/开始使用与 17 个功能页面/视图步骤文案，39 个叶子 key），以及引导静态模板角标 `oobe.sample.badge`（1 个 key，见 `guide-sample/shared.tsx`）。
- 主题即时预览流程与 `appearance-settings.tsx` 保持一致：`setConfig` → `emit("theme-changed")` → `#root` 淡出 → `applyThemeMode` → 派发 `themeChange` → 恢复；主题色仅 `applyThemeColor` + 配置 + `themeChange`。
- 适配约束：桌面与移动骨架用 `wide:`/`narrow:`（按平台而非视口），主内容底部留 `calc(1.25rem + var(--safe-area-bottom, 0px))`；动画用 `lg-float-in`（仅 transform），不在玻璃祖先上叠 blur/opacity。
- 可访问性/交互：左侧步骤栏与移动进度条可显示已完成步骤；首步隐藏「返回」，末步主按钮为 `oobe.actions.finish` 并在 `isFinishing` 时显示 loading；`handleFinish` 即使配置写入异常仍会进入主界面（仅记录日志）。

## `src/components/app-guide.tsx`
**职责**：OOBE 完成后首次进入主界面时播放的蒙版高亮引导，**自动切换页面/视图模式**展示全部主要功能。桌面 17 步（Windows；非 Windows 跳过启动器为 16 步）：左侧栏导航 → 仪表板 → 干员 → 蚀刻章 → 签到 → 抽卡 → 待办 → 地区信息 → 帝江号 → 公开招募 → 基地数据 → 游戏数据 → 账户 → 设置 → 视图切换 → 游戏启动器（切到 `game` 模式）→ 森空岛社区（切到 `skland` 模式）；窄屏 14 步：底部导航 + 上述 13 个数据页面。每步由 `spec.route` / `spec.mode` 驱动路由与 `launcherMode` 切换，通过 `MaskGuide` 高亮锚点；完成或跳过后写入 `oobe_guide_completed`，并把路由与视图模式还原为引导开始前的状态。引导开始期间通过 `@/stores/guidePreview` 开启示例数据预览（布局层以 `GuideSamplePage` 替换真实页面，不发起远程请求），关闭/跳过时恢复真实数据。
**导出**：默认导出 `AppGuide`。
**主要依赖**：`react`（useCallback/useEffect/useRef/useState）、`react-router-dom`（useLocation/useNavigate）、`react-i18next`（useTranslation）、`@/components/ui/mask-guide`（`MaskGuide`）、`@/components/icons`（17 个步骤图标）、`@/utils/platform`（`isNarrowLayout`/`isWindowsPlatform`）、`@/utils/oobe`（`isOobeGuideCompleted`/`completeOobeGuide`/`OOBE_GUIDE_REPLAY_EVENT`）、`@/stores/launcherMode`（`getLauncherMode`/`setLauncherMode`/`LauncherViewMode`）、`@/stores/guidePreview`（`setGuidePreviewActive`）、`@/utils/logger`。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `GuideSpec` | app-guide.tsx:59-66 | `{ id, selector, route?, mode?, windowsOnly?, placement? }`；`route` 为跳转路径，`mode` 为视图模式（默认 `data`），`placement` 为 `MaskGuidePlacement`（说明浮层方位） |
| `PAGE_PLACEMENT` / `DATA_SPECS` | app-guide.tsx:69 / 71-85 | `PAGE_PLACEMENT = "bottom-right"`；13 个数据页面步骤（仪表板 `/`、干员 `/characters`、蚀刻章 `/medals`、签到 `/attendance`、抽卡 `/gacha`、待办 `/todo`、地区 `/domain`、帝江号 `/spaceship`、公开招募 `/recruitment`、基地 `/building`、游戏数据 `/game-data`、账户 `/account`、设置 `/settings`），目标均为 `[data-guide="page-content"]`、`placement: "bottom-right"` |
| `WIDE_SPECS` | app-guide.tsx:87-116 | 桌面步骤：`navigation`（左侧栏，placement `right`） + `DATA_SPECS` + `view`（标题栏视图切换，placement `bottom`） + `launcher`（Windows 专属，切 `game` 模式高亮页面内容，placement `top-left`） + `community`（切 `skland` 模式，目标改为 `[data-guide="community-feed"]` 帖子流区域，placement `bottom-right`） |
| `NARROW_SPECS` | app-guide.tsx:118-127 | 窄屏步骤：`navigation`（底部导航，placement `top`） + `DATA_SPECS`（不包含视图切换/启动器/社区） |
| `buildSpecs` | app-guide.tsx:129-132 | 按 `isNarrowLayout()` 选择列表，并过滤非 Windows 的 `windowsOnly` 步骤（`launcher`） |
| `findVisibleElement` | app-guide.tsx:134-145 | 遍历 `querySelectorAll` 结果，返回首个 `getBoundingClientRect()` 非零且非 `display:none`/`visibility:hidden` 的 `HTMLElement` |
| `AppGuide`（default export） | app-guide.tsx:147-307 | 主组件 |
| 初始化 effect | app-guide.tsx:159-191 | 检查 `isOobeGuideCompleted()`；已完成或无步骤时 `setGuidePreviewActive(false)`；未完成则标记 `previewOwnedRef=true`、开启示例预览、保存 `specs` 并复位 `index` |
| 重播 effect | app-guide.tsx:192-203 | 监听 window `OOBE_GUIDE_REPLAY_EVENT`（`"replayOobeGuide"`）：标记 `previewOwnedRef=true`、开启示例预览，复位 `index=0` 并写入 `buildSpecs()`（若引导已在进行则保留原始记录并从第 1 步重播） |
| 步骤切换 effect | app-guide.tsx:205-221 | 首次执行记录 `originalRef`（当前路由与 `getLauncherMode()`）；按 `spec.mode` 调用 `setLauncherMode`，按 `spec.route` 调用 `navigate(route, { replace: true })`；路由或模式变化后触发页面切换与目标重绘 |
| 卸载清理 effect | app-guide.tsx:223-229 | 仅当 `previewOwnedRef` 为真时关闭示例预览（避免 StrictMode 模拟卸载或外部预激活时误关） |
| `closeGuide` | app-guide.tsx:231-248 | 清空 `specs`；把视图模式与路由还原到 `originalRef`；复位 `previewOwnedRef` 并关闭示例预览；调用 `completeOobeGuide()` 持久化，异常记 `logger.warn(..., "OOBE")` |
| `handleNext` | app-guide.tsx:250-257 | 非末步时 `index + 1` |
| 渲染 | app-guide.tsx:283-306 | 无 `specs` 返回 `null`；否则按 `spec.id` 取图标与 `oobe.guide.steps.<id>.title/desc` 及 `spec.placement` 传入 `MaskGuide`（`target` 动态查询可见锚点；末步 `onNext` 与 `onSkip` 均为 `closeGuide`） |

**备注**：
- 配置键：`oobe_guide_completed`（经 `@/utils/oobe`）；步骤切换中的路由写入会同时触发 `RouteRestore` 更新 `last_route`，关闭引导时恢复原路由并写回。
- `data-guide` 锚点：`sidebar`/`account-entry`/`settings-entry`（`dashboard-sidebar.tsx`）、`view-switch`（`custom-titlebar.tsx`）、`mobile-nav`（`mobile-bottom-nav.tsx`）、`page-content`（`layouts/dashboard.tsx` 森空岛 main、数据模式 main、游戏模式示例预览容器、`layouts/fullscreen.tsx` 全屏页 main，以及 `components/game-page.tsx` 游戏模式内容层）、`community-feed`（`components/guide-sample/community.tsx` 的右侧帖子流 section，仅社区引导步使用，避免高亮整页导致浮层位置不可控）。
- 无 `invoke`/`listen`；i18n 使用 `oobe.guide.*`（17 个步骤 key）；桌面/窄屏切换使用 `isNarrowLayout()`（按平台而非窗口宽度），Windows 判断使用 `isWindowsPlatform()`。
- 示例数据预览：引导激活时 `guidePreview` store 置为 `true`，`layouts/dashboard.tsx` 的三个前台分支均改为渲染 `GuideSamplePage`（见下节），跳过真实页面挂载、API 请求与轮询；关闭引导后恢复。
- 页面切换使用 `navigate(..., { replace: true })`，不会在浏览器历史中留下逐页记录；引导期间 `mask-guide` 全屏拦截点击，只能通过提示框的下一步/上一步/跳过或方向键/Esc 操作。

## `src/components/guide-sample-page.tsx`（与 `src/components/guide-sample/` 模板集）
**职责**：蒙版引导静态示例页的**薄分发入口**（仅 68 行，无业务 JSX）。按 `mode`（`data` / `game` / `skland`）与 `pathname` 返回 `components/guide-sample/` 下对应的纯展示模板：数据模式覆盖 13 个路由页面（含重新设计的 11×5 原生 100px 网格仪表板），`game` 模式渲染启动器模板，`skland` 模式渲染社区信息流模板（右侧帖子流带 `data-guide="community-feed"`）。

**导出**：`GuideSamplePageProps`（接口，guide-sample-page.tsx:18-22）、默认导出 `GuideSamplePage`（guide-sample-page.tsx:31-68）。
**主要依赖**：各 `@/components/guide-sample/*` 默认导出模板与 `@/stores/launcherGame` 的 `LauncherGame` 类型（入口本身不导入 hooks / service）。

| 模板文件 | 默认导出（行） | 复刻的真实页面 / 内容 |
| --- | --- | --- |
| `guide-sample/shared.tsx` | —（公共 helper，139 行） | `GUIDE_NOW_MS`（= `guideSnapshot.meta.capturedAtMs`，所有倒计时固定基准）、`useGuideIsZh`、`GuideMarker`（左下角 `oobe.sample.badge` 角标）、`GuideAccountButton`、`GuideRefreshButton`、`GuidePageHeading`、`formatGuideDate`、`guidePercent` |
| `dashboard.tsx`（约 260 行） | `DashboardGuideSample`（默认导出） | **原生卡片 + 快照填充 Dashboard**：不再手写卡片 JSX，直接挂载从各原生卡片拆出的纯展示 View（`AccountInfoCardView`、`AccountProgressCardView`、`CharacterListCardView`、`SpaceshipCardView`、`AttendanceCardView`、`TodoCardView`），仅把快照数据适配为原生 `AccountBaseInfo`/`ProgressData`/`CharacterItem`/`SpaceShipRoom`/`TodoList` 结构填入。外层按真实 `CardContainer` 的 100px 网格（`left/top = n*100+1`、`width/height = n*100-2`，恒 1:1 不缩放、窄屏横向滚动）摆放 11 列 × 5 行画布，每张卡片尺寸严格等于其 `meta.json` 的 `defaultSize`（签到卡精确为 `3×1` = 298×98px）；干员列表三格固定按名称选角「祀、庄方宜、洁尔佩塔」：祀不在源账号持有列表，取自快照补充数组 `endfield.showcaseChars`，庄方宜与洁尔佩塔取自 `endfield.chars`。默认用户脱敏昵称与头像均为 Mon3tr（`NICKNAME_ALIAS_POOL[0]` + `OPERATOR_ALIAS_CHAR_IDS["Mon3tr"]`） |
| `characters.tsx`（199 行） | `GuideCharacters`（:116） | 干员页：6 个筛选胶囊（静态展示「全部」）、清除键、按稀有度/等级排序的干员立绘卡网格（职业/属性图标、潜能、精英化 + Lv + 稀有度色条） |
| `medals.tsx`（32 行） | `GuideMedals`（:10） | 蚀刻章页：标题计数 + 直接挂载真实纯展示组件 `MedalBrowser`（138 枚快照蚀刻章） |
| `attendance.tsx`（250 行） | `GuideAttendance`（:99） | 签到页：批量签到/刷新按钮、今日/明日奖励摘要、签到状态与按钮、自动签到 `GlassSwitch`、角色胶囊切换、真实 `AttendanceRewards` 奖励墙 |
| `gacha.tsx`（439 行） | `GuideGacha`（:155） | 抽卡页：账户切换/同步按钮、5 分类 `GlassPillGroup`、4 张统计卡、真实 `GachaFunStats` + `GachaStatCharts` + `GachaPityChart`（`allowAvatarNetwork={false}`）、筛选栏与寻访记录表（前 12 条） |
| `todo.tsx`（266 行） | `GuideTodo`（:40） | 待办页：真实 `PageHeader` 与导入/导出/新建按钮、左侧列表卡（搜索/分组开关/列表项）与右侧详情卡（图标、进度环、筛选、排序、快速添加与静态条目行） |
| `domain.tsx`（239 行） | `GuideDomain`（:22） | 区域信息页：区域切换胶囊指示条、区域等级/调度券货币概览、据点卡网格（等级、货币/经验条、上次结算时间，基于 `GUIDE_NOW_MS`） |
| `spaceship.tsx`（241 行） | `GuideSpaceship`（:28） | 帝江号页：舱室数/派驻总数概览与等级一览胶囊、各舱室卡（派驻干员头像 + 心情/信赖条，复用 `spaceship-shared` 的排序与心情/信赖计算函数） |
| `recruitment.tsx`（174 行） | `GuideRecruitment`（:39） | 公开招募页：联络次数卡与 4 个栏位状态卡（倒计时与进度条以 `GUIDE_NOW_MS` 静态计算） |
| `building.tsx`（514 行） | `GuideBuilding`（:52） | 基地页：无人机/宿舍休息/疲劳干员三卡、办公室/训练室两卡、六类设施房间与派驻干员心情条 |
| `game-data.tsx`（584 行） | `GuideGameData`（:144） | 游戏数据页（明日方舟）：主线进度、章节分组卡（封面图/复刻徽标/通关进度）、剿灭、集成战略/保全派驻、生息演算、引航者试炼 |
| `account.tsx`（374 行） | `GuideAccount`（:160） | 账户页：页头操作按钮 + 森空岛账户展开卡（已绑定/未绑定角色双列 `RoleGroup` 与角色行，游戏徽标、u8 授权/当前账户标识） |
| `settings.tsx`（1022 行） | `GuideSettings`（:177） | 设置页：真实 `SettingsSideNav` / `SettingsMobileNav` + 各分组 `GlassCard`（通用、网络代理、游戏启动、外观、系统资源、待办、开发者、关于与更新通道/源），全部行用真实 `SettingsRow` / `SettingsDivider` 与玻璃控件静态填充；关于卡页脚版本号含静态代号 `APP_CODENAME = "wafarin"` |
| `game.tsx`（176 行） | `GuideGame`（:24） | 启动器（`game` 模式）：右上角渠道/截图胶囊、底部横幅 + 公告分类列表盒、右下角时长与「开始游戏」胶囊（复刻 `game-page.tsx` 与 `game-action-panel.tsx` 的 `lg-media-chip` 版式；外层背景在 `layouts/dashboard.tsx` 预览分支用快照 `backgroundUrl`） |
| `community.tsx`（373 行） | `GuideCommunity`（:156） | 森空岛社区（`skland` 模式）：左侧森空岛 logo、搜索键、当前账户块、推荐/关注/版区与游戏筛选导航 + 右侧 `data-guide="community-feed"` 帖子流，直接挂载真实纯展示组件 `FeedCard layout="stream"`（本地快照插图/横幅作为帖子图片） |

**备注**：
- 所有 `guide-sample/` 模板**零 `useEffect`、零 `invoke`、零轮询、零 `Date.now()` 计时**（`dashboard.tsx` 仅用本地 `useState` 保存待办草稿字符串），交互按钮统一 `tabIndex={-1}` + `pointer-events-none`（或直接用 `<span>`/noop 回调呈现），不会抢占焦点或写配置；可挂载的真实组件仅限纯展示组件与纯展示卡片视图（`MedalBrowser`、`AttendanceRewards`、`FeedCard`、`GachaFunStats`、`GachaStatCharts`、`GachaPityChart`、`SettingsSideNav`、`PageHeader`、各卡片 `*CardView` 与玻璃基础组件等），绝不挂载含数据拉取的卡片容器或页面主体。
- 本地资源：全部角色头像/立绘、物品图标、蚀刻章图标、启动器背景与横幅均来自 `public/assets/guide-snapshot/`（`/` 开头的本地路径在 `Img`、`RemoteThumb`、`cacheManager.load` 中直通浏览器），另有静态 `/assets/icons/{profession,property,evolve,potential}/*.png`、`/assets/skland-logo.svg`。
- 文案：页面标题、卡片标题、按钮与字段名全部复用真实 `sidebar.*`、`settings.*`、`media_feed_page.*` 及 `card:*`（`loadAllCards()` 注册的卡片 locale）i18n key；`oobe.sample.*` 只保留 `badge`。
- 由 `layouts/dashboard.tsx` 在 `useGuidePreviewActive()` 为真时渲染（数据/森空岛/游戏三个前台分支），真实页面（含懒加载分包）不会挂载。

## 覆盖清单与横向要点

| 文件 | 行数 | 导出符号 |
| --- | --- | --- |
| custom-modal.tsx | 148 | `CustomModal`、`CustomModalHeader`、`CustomModalBody`、`CustomModalFooter` |
| close-confirm-dialog.tsx | 101 | `CloseConfirmDialog` |
| account-switch-modal.tsx | 220 | 默认 `AccountSwitchModal` |
| add-card-modal.tsx | 234 | `AddCardModal` |
| app-info-drawer.tsx | 71 | `AppInfoDrawer` |
| custom-titlebar.tsx | 575 | `CustomTitlebar`、`TitlebarBrand`、`TitlebarControls`、`TitlebarControlsProps` |
| oobe-flow.tsx | 880 | 默认 `OobeFlow`、`OobeFlowProps` |
| app-guide.tsx | 307 | 默认 `AppGuide` |
| guide-sample-page.tsx | 68 | 默认 `GuideSamplePage`、`GuideSamplePageProps`（分发到 `guide-sample/` 下 15 个模板文件与 `shared.tsx`） |
| game-background-video.tsx | 77 | `GameBackgroundVideo`（命名 + 默认）、`GameBackgroundVideoProps`、`MAX_REBUILDS` |
| game-background-overlay.tsx | 160 | `GameBackgroundOverlay`、`GameBackgroundOverlayProps`、`computeOverlayCoverScale`、叠加层/版本热点位置常量 |
| background-tasks.tsx | 440 | `BackgroundTasksButton`、`formatTaskPercent`、`formatTaskEta`、`formatTaskBytes` |
| game-page.tsx | 469 | `GamePageContent`、`EMPTY_PAGE_DATA`、`fetchPageData`、`getCachedPageData`、`prefetchOtherGame` |
| game-bulletin-modal.tsx | 549 | `GameBulletinModal`、`supportsGameBulletin` |
| endfield-screenshot-gallery.tsx | 1161 | `EndfieldScreenshotGallery` |
| arknights-screenshot-gallery.tsx | 710 | `ArknightsScreenshotGallery` |
| role-select-modal.tsx | 182 | 默认 `RoleSelectModal` |
| tab-editor-modal.tsx | 244 | `TabEditorModal` |
| tab-selector.tsx | 207 | `TabSelector` |
| tab-snapshot.tsx | 81 | `TabSnapshot`（命名 + 默认） |
| screen-color-picker.tsx | 304 | 默认 `ScreenColorPicker` |
| simple-pagination.tsx | 127 | `SimplePagination` |
| dashboard-fab.tsx | 68 | `DashboardFAB` |
| navbar.tsx | 93 | `Navbar` |
| message-card.tsx | 183 | `MessageCard` |
| game-sidebar-rail.tsx | 313 | `GameSidebarRail`、`GameSidebarRailProps` |
| game-switch-rail.tsx | 213 | `GameSwitchRail` |

**invoke 命令汇总**：`minimize_window`、`toggle_maximize_window`、`minimize_to_tray`、`app_quit`（custom-titlebar）；`save_selected_roles`（role-select-modal）；`capture_screen`、`finish_screen_pick`（screen-color-picker）。

**listen 事件汇总**：`tauri://resize`、`tauri://move`（均在 custom-titlebar.tsx）。

**emit / window 事件汇总**：OOBE 切换外观时 `emit("theme-changed")` 并派发 window `"themeChange"`；`AppGuide` 监听 `"replayOobeGuide"`（`OOBE_GUIDE_REPLAY_EVENT`，由开发者页派发）用于重播引导；`custom-titlebar` 的消息/窗口控制同上。

**window 自定义事件**：监听 `manualRefresh`、派发 `accountChanged`（account-switch-modal）；`messageStore` 另派发 `messagesChanged`（本批文件未直接监听）。

**Portal / 层级**：`AppInfoDrawer` → `document.body`（`z-[200]` / 抽屉 `z-[210]`）；`MaskGuide` → `document.body`（遮罩 `z-[10040]`、高亮挖空 `z-[10041]`、浮层 `z-[10042]`）；`DashboardFAB` → `document.body`（`z-50`）；`ScreenColorPicker` → `document.body`（`z-[10000]` / 信息条 `z-[10001]`）；`CustomModal` Backdrop 固定 `z-[100]`；标题栏消息浮层 `z-[220]`。
