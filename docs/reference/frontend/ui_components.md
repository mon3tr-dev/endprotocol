# 通用 UI 组件库 — 文件功能参考

> 逐文件精读源码生成。行号基于当前工作区版本，仅用于快速定位。
> 覆盖 `src/components/ui/` 全部 39 个文件（新增 `mask-guide.tsx`、`radio-group.tsx`、`game-badge.tsx`） + `src/components/` 下 3 个基础文件（共 42 个），以及 `src/components/crash-report-host.tsx` 崩溃提示宿主、`src/components/feed/feed-rich-text.tsx` 富文本行内渲染。

## `src/components/feed/feed-detail-view.tsx`
**职责**：内容详情**整窗视图**（不是弹窗）。占满 `<main>` 内容区，左上角统一返回键（`FeedViewHeader`）；图文帖走「左媒体 / 右信息」两栏，纯文字帖走「左正文与互动 / 右作者与评论区」两栏（`FeedInfoPanel.splitBody`），视频帖走「沉浸式」（媒体铺满 + 浮层按钮 + 右侧滑出评论面板，返回键浮在画面上）。
**导出**：`FeedDetailView`（props: `entry` / `userId` / `onBack` / `onCloseStart?` / `onEntryChanged` / `onOpenLink?` / `onOpenAuthor?` / `videoQueue?` / `onVideoQueueAdvance?` / `onVideoQueueExhausted?` / `switchDirection?` / `postQueue?` / `onPostNavigate?` / `postHasMore?` / `postNextLoading?` / `onPostLoadNext?` / `origin?` / `animateIn?`）、`EntryPatch`。`origin` 是共享元素打开动画的起点矩形；`animateIn` 缺省 `true`，连播/上滑切过来的那一条传 `false`。`onOpenLink` 是正文/热评/评论里**行内链接**的落点，不传 = 内置浏览器。`onCloseStart` 在关闭动画启动时通知页面层提前挂载并淡入背后的瀑布流/上一层视图。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `CHROME_HIDE_DELAY` | feed-detail-view.tsx 约 87 | 视频帖悬浮顶栏静止多久收起（2000ms）；与 `HlsVideo` 控制条的 2400ms 错开 |
| `CLOSE_ANIM_MS` | 约 90 | 关闭动画时长（260ms），必须与 `.flip-out` 的 `animation-duration` 一致 |
| `prefersReducedMotion` | 约 100 | 读 `matchMedia("(prefers-reduced-motion: reduce)")`；无 `matchMedia` 时视为「未要求」 |
| `closing` / `closingRef` / `closeTimerRef` | 约 624 / 634 / 632 | 关闭动画状态（`closing` 驱动 `.flip-out`）、同帧连点挡板、出栈定时器 |
| `OVERLAY_ACTION_CLASS` | 约 78 | 视频画面上的浮层按钮（点赞/收藏/评论）。**纯色不用玻璃**：画面是任意颜色，玻璃在上面会糊成一块 |
| `ACTIVE_ACTION_CLASS` | 约 111 | 互动条「已点赞 / 已收藏」态：**实底主色 + `text-primary-foreground`**。⚠️ 不能用 `bg-primary/15 text-primary` —— 那是浅紫压浅紫，亮色封面上对比度不到 2:1，数字读不出来。`lg-solid` 必须带（撤掉 `.lg-control::before` 的玻璃填充，否则主色被二次压暗） |
| `IDLE_ACTION_CLASS` | 约 114 | 互动条未激活态：`lg-glass-interactive text-foreground` |
| `OVERLAY_ACTION_ACTIVE_CLASS` | 约 96 | 视频浮层按钮的激活态：圆底 `bg-primary text-primary-foreground`。原来是 `text-primary` 描在 `bg-black/55` 上，暗场景视频里看不出激活 |
| `likeFeedback` / `collectFeedback` / `followFeedback` | 约 289 | 信息栏三个互动按钮的点击反馈（`useActionFeedback`，见 [entry_and_app.md](entry_and_app.md)）。光环只给视频浮层用，长条按钮上只有图标缩放 |
| `overlayLikeFeedback` / `overlayCollectFeedback` | 约 783 | 视频浮层两个按钮的反馈，**与信息栏是两套独立状态**：位置互不相干，但 `FeedInfoPanel` 是本组件的子节点，共用一份 phase 会「点浮层、信息栏也跟着弹」 |
| `FeedNextPreview` | 约 130 | 上滑联播的**下一条预览层**：封面 + 标题 + 作者/点赞/时间，**不挂播放器**（避免「划一下试试」也建一路 HLS）。只有当前是视频帖且有下一条时渲染 |
| `FeedInfoPanel` | 约 220 | 作者 / 正文 / 互动合计 / 热评 / 评论区上方随内容滚动的评论输入框（`FeedCommentComposer`）+ 评论列表。**图文帖与视频帖共用一份实现**，只是摆放容器不同。2026-12 起作者行的按钮是**关注 / 已关注**（不再是「主页」），头像与昵称都可点进作者主页；帖子编辑/删除仅作者本人可用，其他作者的内容不渲染管理按钮。话题标签使用独立 `.lg-material` 玻璃胶囊；态度选择器整组使用单层玻璃面板，选项不再各自叠加模糊。正文卡里那行「态度」chip（点赞 / 爱你 / 加油…）已删。评论卡通过 `IntersectionObserver`（`COMMENT_VISIBILITY_MARGIN`）按视口内/外切换 `.lg-material` / `-flat`。**评论支持点赞与回复**（见下方 `toggleCommentLike` / `startReply`） |
| `toggleCommentLike` / `commentLikeOverrides` | `FeedInfoPanel` 内 | 评论点赞：走 `set_skland_comment_like`（网页版 `web/v1/action/trigger|cancel`，action=11），**乐观更新 + 失败严格回滚**；本地覆盖表 `commentLikeOverrides`（`{liked, delta}`）不回写外层的列表快照，楼主评论与楼中楼子回复同一套按钮（实色/ghost 小按钮，不用 `.lg-control`，避免玻璃嵌套） |
| `startReply` / `replyTarget` | `FeedInfoPanel` 内 | 评论回复：点「回复」进入回复模式并聚焦输入框。回复楼主 `parentId`=楼主评论、不带 @；回复楼中楼子回复 `parentId` 仍指楼主（网页版 level=2 一律挂楼主下），被回复人经 @ 提及表达。提交走 `FeedCommentComposer`（见下） |
| `COMMENT_VISIBILITY_MARGIN` | 约 146 | `"20% 0px"`。评论卡按视口可见性分档的 `IntersectionObserver` 余量：视口内（含余量）给 `.lg-material`，视口外给 `-flat`；见下方档位表 |
| `FeedDetailViewProps` | 约 703 | `entry`（已收窄为 `FeedEntry`，视图栈保证非空）等，见上 |
| `FeedDetailView` | 约 757 | 取数（详情 + 第一页评论）、可写点赞/收藏/关注/评论状态、查看器与视频/图文形态切换、连播调度、上滑手势 |
| `nextEntry` | 约 943 | `videoQueue[queueIndex + 1]`：上滑手势的目标。没有它时手势**不启用**（滑到一半去等接口只能弹回来） |
| `postIndex` / `prevPost` / `nextPost` / `renderPostNavActions` | `postIndex` 在 `nextEntry` 之后 | 详情页内手动切上/下一条：队列取外层传入的 `postQueue`（首页推荐流 `entries`，不限视频帖），顶栏 `FeedViewHeader.actions` 渲染「上一篇 / 下一篇」两个按钮（不显示 `xx/xx` 计数，普通顶栏与视频悬浮顶栏各一份）；当前帖在 `postQueue` 中时显示，切换走 `onPostNavigate(entry, dir)`（外层写 `FeedView.switchDir` 并 `replaceTopEntry` 替换栈顶，`switchDir` 透传为 `switchDirection`）。已加载到底且 `postHasMore` 时「下一篇」仍可点，转调 `onPostLoadNext`（拉下一页 **10** 条后切到第一条新内容），期间 `postNextLoading` 显示转圈并禁用。与视频自动连播 `videoQueue` 相互独立 |
| `swipe` | 约 956 | `useFeedSwipeAdvance({enabled, onAdvance})`。`enabled = canAutoAdvance && nextEntry && !commentsOpen`；`onAdvance` 复用 `advanceRef`，与「播完自动切」走同一条路径 |
| `EntryPatch` | 约 42 | `{like?, collect?, commentDelta?, attitudeId?, oldAttitudeId?, unlike?}`：详情视图 → 列表的回写通道 |
| `handleReplyPosted` | `FeedDetailView` 内（`handleCommentPosted` 之后） | 楼中楼回复提交成功后的刷新：总数与楼主评论的 `commentRts.commented` +1、展开该楼中楼并**强刷**（`get_skland_feed_comment_replies`，网页版 `comment/list-by-topic` `parentKind=comment`）；不重拉整个评论列表。经 `FeedInfoPanel.onReplyPosted` 接线 |
| `postImageUrls` / `handleDownloadAllImages` | `FeedDetailView` 内 `galleryImages` 之后 | 汇总图集 `imageList` 与正文 `paragraphs` 内嵌图片块的 `image.url` 并按 URL 去重；按钮在舞台右下角单图下载钮左侧（仅非视频帖且 `postImageUrls.length > 1` 时渲染），调 `downloadImagesBatchToFolder`（后端再按文件名去重并跳过磁盘同名文件），结果经 `addMessage` 汇总（含「打开所在文件夹」动作），全失败走 `pushGlobalAlert` |
| 手动切条过渡与顶部加载条 | `switchDirection` / `.feed-post-switch-next` / `.feed-post-switch-prev` / `.feed-post-progress-bar` | `switchDirection` 存在时，顶栏保持锚定，主体行（媒体+信息栏）按方向做 `28px` 横向滑移 + 微缩放 + 淡入（`--lg-dur-base` / `--lg-ease-emphasized`，终态 `opacity:1` 不影响玻璃稳态）；`loading || postNextLoading` 期间在根容器 `top-0` 铺 `z-20` 的 `h-0.5` 不定态主色进度条，覆盖「拉下一页等待 + 详情/评论请求」两段空窗。自动连播/上滑切条不传 `switchDirection`，不播这套动画 |
| `stageBackdrop` | 约 1174 | 舞台 mica 底色的 `--stage-*` 变量，由 `useStageBackdrop` 按**第一项媒体**（图或视频封面）算出。铺在**包住顶栏与舞台的那层 div**（约 1329）上，而不是只铺舞台 —— 视频帖的悬浮顶栏与浮层互动数字是舞台的**兄弟节点**，变量铺在舞台上它们读不到，会回落到 `:root` 的浅色兜底，表现就是「视频播放时顶部一条白色渐变条」。舞台那一层（约 1449）仍写一份，值相同。视频帖传 `forceDark` |
| `FeedInfoPanel.paragraphs` / `.onOpenLink` | 约 282 / 317 | 正文/热评/评论列表统一走 `FeedRichParagraphs`（`feed-rich-text.tsx`），每段是 `FeedInlineRun[][]`，由 `documentRuns` / `commentBodyRuns` 产出；三处渲染都带上 `onOpenLink`（正文约 513、热评约 644、评论约 735）。**只有正文卡带 `collapsible={bodyCollapsible}`**（约 516）——非文字帖超长折叠为约 8 行并给「展开全文 / 收起全文」，文字帖（`viewKind=3`）一律不折叠；热评与评论列表保持全文 |

**备注**：

- **整窗视图而不是弹窗**（2026-12 改）：早期是固定尺寸玻璃弹窗。改成页面后
  媒体能吃到整个窗口（视频尤其明显），退出方式收敛成**一个返回键**，
  也不再需要「玻璃弹窗不能叠玻璃弹窗」那套互斥规矩。
- **媒体舞台底色是 mica 而不是纯黑**：舞台容器用 `.lg-stage-mica`，
  由 `utils/imageTheme.ts` 从画面**接壤边带**采出的主题色 + 近黑/近白中性底合成，
  详见 `utils_services_b.md` 的 `imageTheme.ts` 一节与 `hooks/useStageBackdrop.ts`。
  视频帖的悬浮顶栏与浮层互动按钮同样改读 `--stage-fg*`，浅色舞台下自动反色。
- **视频帖形态**：媒体吃满整块（`isVideo` 时 `flex-1`），点赞/收藏/评论是浮在画面右侧的按钮列
  （`bottom-24`，同时避开播放器控制条与翻页器圆点），评论面板默认收起、点评论按钮从右侧滑出。
  视频帖**不显示页码与档位角标**（`buildDetailMediaItems` 把配图摘掉 + `MediaPager.hideChrome`），
  顶栏也改成**悬浮**的：`absolute` 叠在画面上，鼠标移动时出现、静止 `CHROME_HIDE_DELAY`（2000ms）后
  淡出（收起时 `pointer-events-none`，否则看不见的条会挡住画面顶部）。返回键就浮在这条里，
  用半透明黑圆底（`tone="onMedia"`），鼠标一动就回来。
- **视频连播**：`videoQueue` 给了（≥2 条）就启用「播完自动切下一条」
  （`MediaPager.onVideoEnded` → `HlsVideo.onEnded`）。⚠️ 有连播时**不能**传 `loop`，
  否则 `ended` 永远不触发。切下一条由外层 `onVideoQueueAdvance` **替换栈顶**完成 ——
  不能用 push，否则连播一串会在栈里堆几十层，用户要按几十次返回。
- **上滑 / 滚轮联播（2026-12）**：视频帖的媒体舞台同时是手势面
  （`hooks/useFeedSwipeAdvance.ts`）。舞台里叠两层，都读同一个 `--feed-swipe-y`：
  **当前条**（含 FLIP 动画层）与**下一条预览层**（`FeedNextPreview`）。
  - **过半（`SWIPE_COMMIT_RATIO = 0.5`）或甩得够快**才切，否则回弹；两者都是弹簧
    积分（松手速度当初始条件），所以「加速度动画」是自然的过冲/收尾，不是线性 transition。
  - ⚠️ **位移层与 FLIP 动画层必须分开**：两者都占 `transform`，挤同一个元素上
    一拖动就会被打开动画盖掉。当前结构是「舞台(手势面/遮罩) → 当前条(位移) →
    FLIP 层(animation) → MediaPager」。
  - ⚠️ 手势生效时舞台给 `touchAction: none`（否则 WebView 先把纵向拖动当滚动吃掉）；
    不生效时**不给**，纵向拖动仍交给外层。也不能常驻 `pan-x`：它与翻页器的 `pan-y`
    取交集后变 `none`，图文帖横滑翻页会变钝。
  - ⚠️ 拖完吞一次 `click`（capture + 350ms），否则松手会被算成点画面 → 暂停。
- **视频帖收起评论面板的手势**：点**画面**（`MediaPager.onVideoTap` → `HlsVideo.onStageClick` 返回 `true`，
  于是这次点击既不暂停播放、又收起了面板）。面板头部另有返回键（收起面板本身）。
  面板过渡同时动 `transform` + `opacity`（`--lg-dur-slow` + `--lg-ease-emphasized`），
  收起用 `translate-x-6`（不是 `translate-x-full`）—— 短距位移配淡出比整块滑出去柔和得多。
- **图文帖形态**：`wide:flex-row`，左媒体 `flex-1`、右信息 `wide:w-[380px]`；窄屏上下堆叠（媒体 38dvh + 信息吃剩余）。
- ⚠️ **两套排布必须是同一份 DOM**（用 `wide:` 类切换），不要写 `wide:hidden` / `wide:flex` 两份兄弟节点 ——
  那会把信息面板和评论列表渲染两次（DOM 翻倍、头像各下载一次）。
- 信息面板内部只有一个**可滚动区**（作者 → 正文 → 互动 → 热评 → 评论输入框 → 评论列表）；评论输入框随内容滚动，位于评论区上方（2026-12 改，原先钉在面板底部）。
- **纯文字帖（`splitBody={!hasMedia}`）**：`FeedInfoPanel` 把各块抽成 `authorSection` / `bodySection` / `actionsSection` / `commentsSection` 四份 JSX 常量复用（不复制组件实例），分栏时左栏独立滚动放正文 + 标签 + 互动操作，右栏固定 `wide:w-[380px]`、独立滚动放作者行 + 热评 + 评论输入框与列表（`scrollRef` 评论视口观察器挂在右栏滚动容器上）；窄屏 `flex-col` 上下分栏。正文卡顶部在非 loading/error 时显示帖子标题（`text-xl` + `border-separator/50` 淡分割线），无标题不占位。
- **玻璃下沉到卡片级，外壳只做版面**（2026-12 修）：信息栏里的每一块内容各自是一张玻璃卡，
  与数据页那种「一叠玻璃卡」同一套语言；**外壳不再是一整片真玻璃**（图文右栏干脆不挂材质，视频面板只挂无模糊的 `-flat` 当底）。
 早先的做法是外壳挂一层 `.lg-material`、内层做纯色叠加（`-row` / `-comment`），省实例数，
 但整块面板变成一片连续的模糊底 —— 正文、点赞数、评论糊在同一张玻璃上，没有卡片边界，用户明确要求改成卡片叠层。
  - **`FeedInfoPanel` 的卡片档位**：
    | 卡片 | 类 | 为什么 |
    |---|---|---|
    | 作者行 | `.lg-material` | 关注按钮改为 `ghost`（不带 `.lg-control`）后卡内无 blur 子件；一屏恒一块 |
    | 正文 | `.lg-material` | 卡内只有富文本；一屏固定一块（原来那行态度 chip 已删） |
    | 互动条（点赞/收藏/评论数） | `lg-material-flat` | 内含 2 个 `.lg-control` |
    | 热门评论 | `.lg-material` | 一屏恒一条，卡内无玻璃子件；`border-primary/25` 与普通评论区分 |
    | 评论（视口内，含 20% 余量） | `.lg-material` | 由 `IntersectionObserver` 判定（与 `feed-relation-view.tsx` 同一套做法）；视口内每条都是真玻璃，避免同屏材质断层 |
    | 评论（视口外） | `lg-material-flat` | **条数无上限**（翻页越多越多、永不卸载），屏外条目零 blur，活模糊层数只跟视口容量有关、不随翻页增长 |
    | 评论输入区 | 外壳透明 + `lg-field` textarea | `<textarea>` 是替换元素，`::before` 不渲染、`backdrop-filter: none` |
  - **判据**：`-flat` 与 `.lg-material` 是同一族材质（同噪点/边缘柔光/阴影，实度 +14%），唯一差别是那层实时模糊。
    真模糊只给「实例数有上限 **且** 卡内没有 `backdrop-filter` 子件」的位置；两者缺一就用 `-flat`。
    嵌套禁令见 `globals.css` 末尾「性能预算」（backdrop-filter 元素互为祖先不得超过一层）。
  - **卡内放按钮 ≠ 宿主只能 `-flat`**：`GlassButton` 的 `ghost` / `tertiary` 变体不带 `.lg-control`，放进玻璃卡不会嵌套。作者行与作者主页资料区就是靠这一点升回 `.lg-material` 的（关注按钮改 `ghost`，强调由 `text-primary` / `text-muted` 承担）。⚠️ `defaultVariants.variant` 是 `secondary`，省略 `variant` 等于把玻璃底挂回来。
  - **外壳本身**：两处处理不同，别混。
    - 图文帖右栏（`feed-detail-view.tsx` 里那层 `wide:w-[380px]` 的 div）**完全不挂材质**，只留
      `flex / border-separator`：材质全在 `FeedInfoPanel` 的卡片上，外壳再挂一层就成了「玻璃里套玻璃」，
      而且那层模糊会把壁纸糊掉、卡片反而看不出边界。
    - 视频滑出面板**必须**挂 `lg-material-flat`：右手边就是视频画面，没有底的话正文直接压在视频上读不出。
      不能挂真玻璃——面板内有 `GlassButton` 返回键 + 两张 `.lg-material` 卡，任何组合都是嵌套。
    ⚠️ 加材质时**必须删同元素的 `bg-*`**：utilities 层会覆盖 components 层的填充，卡片当场塌成实色板。
  - `FeedInfoPanel` 的 `overflow-y-auto` 在**可滚动区那一层**，材质宿主都是它的子元素 —— 不要把滚动挪到卡片上，否则 `::before` 描边会被内容一起滚走。
  - ⚠️ 视频帖面板的 `transform + opacity` 过渡仍然保留，理由写在该处注释里：**两个稳态都安全**（展开态恒 `opacity-100` 不建 backdrop root；收起态 `opacity-0` 且已 `inert` + `pointer-events-none`，看不见就不算退化）。`opacity < 1` 期间面板**内部的**两张 `.lg-material` 卡会采样不到视频、退化成半透明色。**若将来加一个常驻可见的半透明态，必须把 opacity 从过渡里拿掉。**
- **互动条的激活态配色（2026-12 修）**：已点赞 / 已收藏从 `bg-primary/15 text-primary`
  改成 **`bg-primary text-primary-foreground`**（`ACTIVE_ACTION_CLASS`）。原来那套是
  浅紫字压在 15% 浅紫底上，在亮色封面透出的背景里对比度不到 2:1，用户明确反馈
  「点赞收藏后有点看不清」。标签行跟着切成 `text-primary-foreground/80`。
  ⚠️ 这套改动与 `bg-danger text-danger-foreground` 是同一套语义配对，两种主题都稳过 4.5:1；
  `lg-solid` 必须保留，否则 `.lg-control::before` 的玻璃 tint 会把主色压成灰紫。
- **作者行 = 关注入口（2026-12 改）**：原来的「主页」按钮（`view_profile`）换成
  **关注 / 已关注**，进作者主页改由**头像 + 昵称**承担。关注态来自
  `entry.userRel.follow`，详情返回后再用 `detailResult.userRel.follow` 覆盖一次
  （与 `liked` / `collected` 完全同构）。`relation/change` 只回 `{code:0}`，所以是
  **乐观更新 + 失败严格回滚**。
  - `authorId === userId`（自己关注自己）时**不渲染按钮**：`FeedInfoPanel` 的
    `onToggleFollow` 传 `undefined` 即可，按钮自然消失。
  - 头像用 `<button>` 包住 `RemoteThumb`（不是给缩略图挂 `onClick`，否则键盘用户按不到），
    ⚠️ **不能嵌进昵称那个 `<button>`** —— 按钮不能嵌套按钮，浏览器会拆掉一个、布局跟着塌。
  - `onOpenAuthor` 在本组件只有 **1 个参数**（`authorId`），与 `FeedCard` 的
    `(authorId, avatar?)` 不同 —— 详情页没有卡片可量矩形，共享元素动画退化为普通入场。
- **点赞 / 收藏 / 关注的点击反馈（2026-12 加）**：`useActionFeedback` 给出 `phase`
  （`pop` 激活 / `unpop` 取消）与 `burstKey`，图标套 `actionIconClass(phase)`。
  - **图标上缩放的，不是按钮**：按钮是 `.lg-control` 玻璃宿主，给它挂 `transform`
    会变成 backdrop root，`::before` 的 `backdrop-filter` 当场采不到背后的壁纸 ——
    这个坑 `globals.css` 的 `.lg-glass-interactive` 一节已经踩过一次。
  - **光环（`.lg-action-burst`）只给视频浮层**那种 40×40 圆底按钮。信息栏是
    「图标 + 数字 + 文字」的长条，`inset: 0` 的径向渐变铺上去会变成一道横扫的光斑。
  - 光环做成**中空环**而不是实心渐变：实心版最不透明处正好压在图标上，激活瞬间
    图标被糊掉 —— 而那一刻用户最想看清的正是图标变成了实心。
  - **关注按钮两端都保留图标**（未关注 `PlusIcon` / 已关注 `CheckIcon`，各自不同的
    `key`）。写成「未关注才有加号」会让点下去时加号被卸载，元素连同 `key` 一起消失，
    缩放动画根本没有机会播 —— 表现就是「点了关注，按钮换了文字，什么也没动」。
    两个 `key` 让 React 重建图标元素，新元素一挂载就带着动画类跑一遍。
  - 浮层与信息栏**各持一套**反馈状态：共用一份会让「点浮层、信息栏图标也跟着弹」。
  - 失败回滚同样会播 `unpop`，视觉上正好表达「刚才那下被撤销了」。
  - `prefers-reduced-motion` 不用在这里处理，`globals.css` 末尾的全局规则会压到 80ms。
  - **busy 期不降透明度**：信息栏的点赞 / 收藏原先带 `disabled:opacity-50`
    （`buttonVariants` 基础类也有一份，`GlassButton` 在 `isDisabled` 时命中）。
    请求期间 `actionBusy` / `followBusy` 置 true，按钮被压成半透明、几百毫秒后
    恢复 —— 而这一下正好叠在**乐观更新已经生效**的画面上（底色已转主色、
    图标已实心），看起来像「点坏了」，一次点击里闪两下透明度。现在拦连点仍靠
    原生 `disabled`，但视觉上不再变暗：信息栏两处直接删掉 `disabled:opacity-50`，
    关注按钮用 `disabled:opacity-100` 覆盖基础类（`twMerge` 能正确覆盖同名
    `disabled:` 变体，已实测）。全库没有任何 `:disabled` / `[disabled]` 的
    CSS 变暗规则，所以覆盖类名就够。
  - **已关注态用 `secondary`，不是 `tertiary`**：`tertiary` 是
    `bg-transparent` 且**不带 `lg-control`**（玻璃底只挂在
    primary/secondary/outline/danger 四个变体上），点完关注后按钮会塌成一块
    纯透明，只剩灰字「已关注」—— 用户看到的就是「背景直接消失」。`secondary`
    的 `lg-control lg-glass-interactive` 提供 `::before` 玻璃填充
    （`--lg-fill-control`），既是「已生效」的次级语义，又不会塌掉。
    `aria-pressed` 不影响玻璃填充（只有 `aria-checked` 会命中），无需额外处理。
- ⚠️ **详情 effect 的依赖只能有 `itemId`**，不能放 `entry` 对象：点赞/收藏会 `setEntries`，传进来的 `entry` 换了新引用但内容没变，effect 会重跑 → 正文被清空 → 闪一下「加载正文」。
- 视频走 `HlsVideo`（`autoPlay` + `defaultMuted`：静音起播才不会被 WebView 拦）。
- `ImageViewer` 是唯一保留的浮层（大图查看器），portal 到 body；
  传进去的必须是**和翻页器同一份** `imageList`（视频封面被剔除后的下标才对得上）。
- **关闭动画**：`handleClose` 先挂 `.flip-out`（`opacity 1→0` + `scale(0.98)`，
  `--lg-dur-base` + `--lg-ease-exit`），同时通过 `onCloseStart` 让页面层把上一层视图挂到背后并
  挂 `.feed-view-enter` 同步淡入（交叉过渡，避免淡出期间只露空背景），到点才 `onBack()` 出栈。
  - ⚠️ **不反向 FLIP 缩回卡片**：详情打开期间列表是卸载的（`media-feed.tsx` 只渲染活动层），
    缩回卡片原位只会在那儿露出一块空背景，看起来是「缩没了」而不是「回到列表」。
  - 详情在视图栈里单独占一层，关闭动画期间即使背后挂上了瀑布流也保持在原位置不重挂载，
    否则 `closing` 状态丢失、淡出会被打断。
  - 这里**可以**动 `opacity`：元素本来就要消失，与 `.viewer-image-in` 同一豁免
    （入场才必须只用 transform，见 `styles/globals.css` 的 backdrop root 约束）。
  - 时序用 `setTimeout`（`CLOSE_ANIM_MS`）而不是 `onAnimationEnd`：元素被外层连带卸载、
    或被 `prefers-reduced-motion` 压成 80ms 时 `animationend` 不可靠，漏一次就永远关不掉。
  - `prefers-reduced-motion` 下**直接出栈**，不留 260ms 的全透明死等；`closingRef` 挡同帧连点。

## `src/components/feed/feed-comment-composer.tsx`
**职责**：详情页评论输入框（位于评论区上方、随内容滚动），支持小表情 / 大贴纸、图片上传与 @ 提及；提交走网页版 `submit_skland_web_comment`，按 v1 `format` + slices 序列化。支持**楼中楼回复模式**：外层传入 `replyTarget` 时以 `level=2`、`parentId=楼主评论 id` 提交，被回复人经 @ 提及写进 `atSlice`（与独立评论页 `feed-web-comments` 同一套约定）；指示条可取消，提交成功后回调 `onPosted(replyParentId?)` 并触发 `onCancelReply`。
**导出**：`FeedCommentComposer`（props: `userId` / `itemId` / `onPosted(replyParentId?)` / `replyTarget?` / `onCancelReply?`）。

| 符号 | 说明 |
|---|---|
| `detectMentionQuery` | 从光标前文本识别 `@关键词`（关键词最多 15 字），驱动提及候选面板 |
| `syncMention` / `insertMentionTrigger` / `pickMention` | 输入 `@` 或其按钮唤出候选；选中后写入 `@昵称 ` 并记录 `{uid, nickname}`，提交时由 `buildWebCommentDraft` 转 `atSlice` |
| `upload` | `readLocalImageFile` + `uploadSklandImage`；仅 png/jpeg/webp/gif、单张 ≤15MB、最多 9 张，结果以缩略图 chip 展示可移除 |
| `submit` | `buildWebCommentDraft`（文本 / 提及 / 小表情 `[​文案​]` / 大贴纸 `emoji` id / `imageListSlice`；回复模式 `level=2` + 目标 @ 提及）→ `submitSklandWebComment`；成功后清空状态并 `onPosted(replyParentId?)` 触发外层刷新 |
| 表情选择器 | 首次打开 `loadStickerEntries()` 拉清单；页签区分小表情（`data.emoji`）与贴纸（`data.list`），选中的资源以 chip 列在输入框上方 |

## `src/components/feed/feed-web-comments.tsx`
**职责**：网页版 Feed 评论页，支持排序、只看楼主、楼中楼翻页、评论点赞、作者置顶、作者删除、回复、表情与图片上传。
**导出**：`FeedWebComments`（props: `userId` / `itemId` / `authorId` / `onBack` / `onOpenLink?` / `onChanged?` / `embedded?`）。

| 符号 | 说明 |
|---|---|
| `parseWebComment` / `parseWebRows` | 将网页 `{meta,subMetas}` 与旧版 `format` / slices 归一为富文本 runs |
| `ThreadState` / `readThread` | 每条根评论保存分页 token 与 `listId`；同一回复线程翻页复用 list id |
| `like` / `remove` / `pin` / `submit` | 分别处理评论表态、删除、置顶、发送与失败反馈；删除/发布通过 `onChanged` 回写帖子评论数 |
| `actions` | 置顶只显示给帖子作者，删除只显示给评论作者 |
| `upload` / `EmojiPicture` | 用户选图后上传；表情清单图片缓存优先，失败时保留文字占位 |

## `src/components/feed/feed-boards-view.tsx`
**职责**：网页版版区 / 话题发现视图（从原 `feed-discovery-views.tsx` 拆出并重做），导出 `FeedDiscoveryView`：固定的桌面左侧游戏栏（不随内容滚动） + 移动端游戏页签、游戏头图与简介、带图标的分区导航、置顶 / 推荐 / 公告条、直播入口、按当前游戏拉取的热门话题、官方分区内容分类筛选、普通分区排序条、话题头图 / 统计 / 关注 / 公告、与首页推荐流一致的单列 `FeedCard layout="stream"` 流；滚动接近底部时自动补页（无手动加载更多按钮）。

| 符号 | 说明 |
|---|---|
| `useDiscovery` | 版区 / 话题流状态：推荐分区（`kind=30`）走 `/web/v2/rec/index`，其他分区走 `/web/v2/home/index`（官方固定 `sortType=2` 并传 `contentCategoryId`，普通分区按 `defaultSortType` / 分段排序）；分页复用 `listId`，竞态用 generation 序号丢弃旧结果；公告 / 直播 / 热门话题随首屏串行追加；点赞 / 收藏乐观更新并失败回滚。支持从 `initial: DiscoverySnapshot` 恢复 entries/hasMore/游标/公告/热门话题/`tagInfo`，记录 `loadedKey`；导出 `reloadExtras` / `reloadTagInfo` / `patchTagInfoFollow` 供返回恢复后后台刷新或乐观关注回写 |
| `CardStream` | 单列（`max-w-4xl`）`FeedCard layout="stream"` 列表，一行一条；视频 / 图文 / 纯文字沿用推荐流卡片格式，并透传 `attitudeOptions` 展示表态图标 |
| `GameRailButton` / `MobileGameTabs` / `GameHero` | 游戏切换：桌面左侧栏 + 移动端横向页签；头图使用 `pcBackgroundUrl` / `underlyingGraph` 并叠加游戏图标与简介（不再显示分区名标签） |
| `CateTabs` / `OfficialFilterBar` | 带图标的分区导航；官方分区内容分类过滤条（含「全部」） |
| `LiveBanner` / `BulletinList` / `BulletinCoverStrip` / `HotTopics` | 推荐分区直播入口、文字公告行、封面公告卡与热门话题胶囊；点击话题通过 `pushView({kind:"tag"})` 进入话题视图。`LiveBanner` 为具名导出，首页 `media-feed.tsx` 的直播条直接复用它 |
| `TagHero` | 话题简介、作品 / 浏览统计、公告与关注按钮；直接使用发现状态里的 `tagInfo`，不再重复拉取；关注切换通过 `onFollowingChange` 同步回父层 `tagInfo`（含失败回滚） |

整窗发现视图在离开（如进入帖子详情）时写入 `DiscoverySnapshot` 快照（key 为 `feed:discovery:boards:<userId>` 或 `feed:discovery:tag:<userId>:<tagId>`，含筛选状态、`attitudeOptions` 与滚动位置）；返回挂载时同步恢复并跳过同请求 key 的初始加载，`useLayoutEffect` 用 `restoreFeedScrollTop` 还原滚动，仅后台调用 `reloadExtras` / 必要时 `reloadTagInfo` 补齐次要数据。

视图内游戏栏、页签、分区导航、头图、直播 / 公告 / 热门话题、筛选与排序面板统一使用 `.lg-material` 真模糊玻璃材质，交互状态复用 `.lg-selected` / `.lg-hoverable` / `.lg-glass-interactive` / `.lg-tag` / `.lg-inset`；`CardStream` 的 `FeedCard` 走 `.lg-material`（与首页推荐流一致）。

## `src/components/feed/feed-discovery-views.tsx`
**职责**：网页版 Feed 创作管理视图，导出 `FeedComposeView`（文字 / 图文编辑、本地草稿、确认发布）与 `FeedCreationsView`（已发布 / 审核中 / 本地草稿、编辑 / 删除）。版区 / 话题视图已迁至 `feed-boards-view.tsx`。

| 符号 | 说明 |
|---|---|
| `FeedComposeView` | 本地自动保存不上传草稿；用户确认后才调用创作发布命令；图像经 WebView 读取后由后端走票据上传 |
| `FeedCreationsView` | 草稿只保存在本机；远端删除有确认；编辑前取创作详情 |

## `src/components/feed/feed-rich-text.tsx`
**职责**：把 `document` / `comment` 富文本的行内元素（`text` / `emoji` / `sticker` / `link` / `at`）渲染成一段可读文字。原先只认 `kind === "text"`，纯表情/贴纸评论会**整条渲染成空**（抓包 263 篇正文里 40 篇如此）。表情与贴纸**显示真实图片**（2026-12 接入，见 `utils_services_b.md` 的 `stickerAssets.ts`）。`FeedRichParagraphs` 另提供可选的**超长折叠**：仅非文字帖的详情正文开启，折叠到固定高度并给「展开全文 / 收起全文」；文字帖（`viewKind=3`，正文可含 `image` 块）与短正文不折叠、不出按钮。
**导出**：`FeedInlineRuns`（props: `runs: FeedInlineRun[]` / `onOpenLink?`）、`FeedRichParagraphs`（props: `paragraphs: FeedInlineRun[][]` / `onOpenLink?` / `className?` / `paragraphClassName?` / `collapsible?` / `collapsedHeight?` / `onOpenImage?`）。`onOpenLink` 不传时链接走内置浏览器；`collapsible` 默认 `false`，`collapsedHeight` 默认 182；`onOpenImage` 不传时正文里的插图不可点开。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `LINK_CLASS` / `ASSET_CLASS` / `STICKER_IMG_CLASS` | feed-rich-text.tsx:56 / 60 / 71 | 链接样式；表情的**文字胶囊**兜底样式；表情/贴纸**真图**样式（`h-[1.35em]` 按字号缩放 + `align-[-0.32em]` 压到基线中段，避免把行撑开） |
| `LinkRun` | :81 | `http(s)` 链接渲染成 `<button>`，点击走 `onOpenLink`（外层注入，见备注），**没给就退化成** `openInAppBrowser`；`skland://` 深链（话题 `skland://tag?id=…`）渲染成**不可点的**主色 span —— 应用内没有对应页面，能点却什么都不发生更糟 |
| `StickerRun` | :131 | `emoji` / `sticker`：`useStickerImage(run.assetId)` 拿 **blob URL** 画 `<img>`（`alt`/`title` 用文案，图裂时浏览器显示文案、读屏器读得懂）；拿不到图（离线 / 清单无此 id / 下载失败）退回 `ASSET_CLASS` 文字胶囊 |
| `RuleRun` | :149 | `horizontalLine` 块 → `<hr className="my-3 h-px border-0 bg-separator/70">`。`kind` 编号 2/4 只是样式档位，统一画成一条细线 |
| `Run` | :154 | 单个 `FeedInlineRun` 的分发。`rule` → `RuleRun`；`at` 用主色；`bold` / `italic` / `strikeThrough` / `underline` 逐项转 CSS |
| `InlineImage` | :190 | **行内**图片（网页版旧格式的 `type: "image"`）：`max-h-[1.5em]` 贴着行高，不独占一行 |
| `isNeutral(color)` | :193 | 丢掉「近黑」的 `color`。服务端给正文默认色下发的是硬编码 `#222222`（130/151 次），深色主题下照搬会让整段文字变黑 |
| `isDarkSurface()` | :214 | 读 `<html class>` 判断当前是否深色主题（`isNeutral` 只在深色下丢弃近黑） |
| `FeedInlineRuns` | :220 | 一行内联元素，`<span>` 序列；把 `onOpenLink` 透传给 `Run` |
| `DEFAULT_COLLAPSED_HEIGHT` | :244 | `182`（px）：详情正文 `text-sm` + `leading-relaxed` 下约 8 行；段落间 6px gap 与分隔线都计入这一高度上限 |
| `COLLAPSED_FADE_MASK` | :253 | 折叠态正文视口底部的渐隐 `mask-image`（只挂在正文视口层，不挂 `.lg-material` 卡片自身） |
| `BODY_TOGGLE_CLASS` | :257 | 「展开全文 / 收起全文」整行小字按钮（主色 `text-primary-text`，不挂玻璃底/模糊，避免与正文玻璃卡嵌套） |
| `FeedRichParagraphs` | :298 | 段落列表，每段一个 `<p>`；空段落跳过；**分隔线段不套 `<p>`**（`<hr>` 不是 `<p>` 的合法子元素，浏览器会提前闭合它）。未传 `collapsible` 时与原先完全一致（只返回段落容器） |

**备注**：
- 行内元素 → `FeedInlineRun` 的归一化在 `types/feed.ts`（`documentRuns` / `commentBodyRuns`），
  本文件**只负责渲染**，不做结构解析。
- `link.text` 是裸字符串（不是 `{ text }`），`display_text` / `inlineRun` 里都单独开了分支。
- **表情/贴纸是真图**：`FeedInlineRun.assetId` 是贴纸清单里的资源 id，交给
  `src/utils/stickerAssets.ts` 解析成 `cdn + "/" + path`，再经 `useCachedImage` →
  后端 `download_image` 取本地 blob（CDN 要 Referer，裸 `<img src>` 会裂图）。
  服务端给的 `text`（「干杯」「加油」）只作为不可用时的兜底与无障碍文案。
- `StickerRun` 必须**单独成组件**：`Run` 对 `text` 片段是提前 return 的，
  hook 不能写在条件分支里。
- **行内链接的落点由外层注入**（`onOpenLink`，2026-12 加）：正文里常出现指向
  站内帖子的 `https://www.skland.com/article?id=<itemId>`（分享文案粘进正文、
  官方活动引导）。交给内置浏览器要先加载整站再跳转，而**帖子 id → 详情视图**
  的换算只有页面层会做（`pages/media-feed.tsx` 的 `openNotificationLink`，
  与消息中心、简介里的同一类链接共用一条路径）。本文件只渲染、不认识帖子 id，
  所以只把 href 透传出去；不传 `onOpenLink` 时仍是内置浏览器（独立使用不退化）。
- **正文超长折叠（`collapsible`）**：
  - **只有详情正文启用，文字帖例外**：`feed-detail-view.tsx` 的正文卡传 `collapsible={bodyCollapsible}`（`Number(sourceItem?.viewKind) !== 3`），文字帖（`viewKind=3`）不管正文多长都不折叠（其正文可含 `image` 块，类型判断只看 `viewKind`）；热评与评论列表不传，长评论始终全文显示。卡片外层的 `.lg-material` / `lg-material-flat`、渐进玻璃预算与评论的视口分档均不变（折叠按钮是透明小字，不带 `.lg-control`）。
  - **按自然高度判断，不按段数**：外层视口负责 `max-height: collapsedHeight` + `overflow-hidden`，内层 `contentRef` 始终按完整正文排版；`useLayoutEffect` + `ResizeObserver` 量内层的实际高度，超过 `collapsedHeight + 1px` 才判定溢出并渲染按钮/底部渐隐。短帖、恰好不溢出的帖子不会被裁、不出按钮、不加 mask；容器变宽变窄时自动重算（宽到能容纳全文会收起按钮）。
  - **渐隐 mask 只挂在视口层**：卡片宿主本身有 `backdrop-filter`，若把 `mask-image` 加到 `.lg-material` 宿主，Android WebView 上会触发 mask 与 backdrop-filter 同元素失效的坑（见 `globals.css` 的 `.frost-drawer`）。视口本身无背景，只裁切/遮罩正文；折叠态 `mask-image` + `-webkit-mask-image` 由内联样式成对写入。
  - **展开 / 收起**：按钮两端的 `aria-expanded` / `aria-controls` 指向正文视口；文案取 `media_feed_page.expand_body` / `collapse_body`（zh「展开全文 / 收起全文」，en「Read full post / Collapse post」）。展开后无 max-height、无 mask、无 `overflow-hidden`，全文与所有行内链接正常可点/可读；`ChevronDownIcon` 旋转 180°。
  - **键盘与链接**：按钮是正文卡内除链接外唯一的折叠控件。折叠态下可见的链接仍可鼠标点击且**不会顺带展开整篇**（鼠标聚焦不滚动 `overflow-hidden` 视口）。Chromium 用 Tab 聚焦被裁掉的链接时**会先把 `overflow:hidden` 容器滚动**让目标露出（顶部被滚走），所以 `onFocusCapture` 用 `目标底边 + 视口 scrollTop` 与视口底边比较，命中真正被裁掉的链接时先归零 `scrollTop` 再展开，正文从顶部完整显示，键盘焦点不会停在看不见的链接上。
  - **收起后按钮留在视口内**：只有用户点击「收起全文」才置位 `keepToggleInViewRef`，在 `useLayoutEffect` 里对按钮 `scrollIntoView({ block: "nearest" })`，正文缩短后按钮/正文开头回到可见区域，不会把用户留在下方评论区以为正文消失。正文数组换成新的一份（刷新详情）时 `useLayoutEffect` 自动回到折叠态且不滚动；被替换为短帖时按钮消失。
  - 外层折叠包装为 `min-w-0`，`className`（`flex flex-col gap-1.5`）仍只作用在段落容器上；渐变高度 `2.75rem` 只是视觉淡出，不影响自然高度判断。
- **正文块级插图（2026-12-19）**：`paragraphs` 里出现 `kind: "image"` 的段时，
  渲染成**可点开的按钮**（`aria-haspopup="dialog"`），内部交给
  `components/feed/feed-document-image.tsx` 的 `FeedDocumentImage` 画图。
  ⚠️ 早先的实现**跳过**了 `image` 块，理由是「图与 `item.imageList` 重复」——
  那只对纯图集帖成立；活动帖的「结果公示」名单图**只**在 `image` 块里，
  跳过 = 整段结果公示在正文里消失。
  标题块（`textKind` 为 `heading1` / `heading2`）额外加粗放大一级。

## `src/components/feed/feed-document-image.tsx`
**职责**：正文**块级插图**的绘制（`document.blockMap[id].image`）。
**导出**：`FeedDocumentImage`（props: `image: FeedImage`）。

**要点**：
- **取 `fullScreen` 档而不是原图**：块里的 `image.infos` 实测是**空数组**，
  只有原图地址（4000px 级、600KB+）。`documentRuns(doc, images)` 已把
  `item.imageList` 里同 id 的那份 `infos` 合并进来，这里才能走
  `preferredImageUrl`（与图集同一口径）。
- 缩放档取不到时**退回原图地址**；再失败显示占位块（不留裂图）。
- 占位块按**原图比例**留位（不是固定 16:9）—— 获奖名单图是 443×157，
  用 16:9 会留出一大片空白、图一加载出来就跳。

## `src/components/feed/feed-comment-images.tsx`
**职责**：评论**附件**（`comment.images`）的图集渲染。
**导出**：`FeedCommentImages`（props: `comment: FeedComment`）。

**要点**：
- ⚠️ **「有图就渲染」**：真实接口里一条评论可以**只发图**（正文 `document`
  为空）。早先只看正文 → 这类评论变成一张空白卡片（用户报「评论加载不出来」）。
- 一张图：按**原图比例**显示（最多 256px 高），不裁切。多张：3 列方格，
  第 3 格叠「还有 N 张」，点开进 `ImageViewer` 看原图。
- 单图尺寸**算出来**（`Math.min(256, height)` × 原图比例）而不是靠 CSS
  `aspect-ratio`：`aspect-ratio` + `max-h` 组合下宽度要问高度、高度又没定 →
  整条声明解析成 0，缩略图塌成 60px 的窄条。
- 多图的列宽用 `w-[calc((100%_-_0.75rem)/3)]` —— Tailwind 的 `calc()` 里
  **减号两侧必须有空格**，写成 `100%-0.75rem` 整条声明无效（宽度塌成内容宽）。

## `src/components/feed/feed-view-header.tsx`
**职责**：详情 / 搜索 / 作者主页三个整窗视图共用的顶栏 —— **左上角返回键** + 标题 + 右侧动作区。
**导出**：`FeedViewHeader`（props: `title?` / `onBack` / `actions?` / `tone?`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `FeedViewHeader` | feed-view-header.tsx:26 | 宽屏 `h-12`、窄屏（`narrow:`，仅 Android）`narrow:h-14` 定高条；返回键 `ChevronLeftIcon`（`GlassButton`，窄屏热区放大到 `narrow:h-11 narrow:w-11` = 44px）；标题 `min-w-0 truncate`，`actions` 区窄屏按钮最小高度 `40px` |

**备注**：`tone="onMedia"` 用于视频帖 —— 返回键换成半透明黑圆底、文字转白，压在画面上仍可读。
三个视图共用一份实现，避免返回键的位置/尺寸/点击区域各自漂移（弹窗时代就出现过三种不同的关闭按钮）。

## `src/components/feed/feed-search-view.tsx`
**职责**：森空岛搜索**整窗视图**：热词（`search/hot`）→ 联想（`search/suggestion`，防抖 260ms）→ 结果瀑布流（`search/item`），三段式。
**导出**：`FeedSearchView`（props: `userId` / `onBack` / `onOpenEntry` / `onOpenAuthor?`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `SUGGEST_DEBOUNCE` | feed-search-view.tsx:42 | 联想防抖 **260ms**（官方是每敲一下就发一次，桌面键盘输入更快必须防抖，否则每个字符都打一次签名请求） |
| `FeedSearchView` | 约 69 | 顶栏 = 返回键 + 搜索框（常驻，结果滚它不滚）；`browsing`（未提交）时展示热词/联想，提交后展示结果 + 触底翻页 |
| `characterCards` / `tagCards` / `hasHead` | 约 375 | 从 `head` 派生：`characterCards` 去重并丢掉缺 `id`/`name` 的项（`character` 优先、`arknightsCharacter` 兜底）；`tagCards` 过滤掉没有 `tag.name` 的；`hasHead` 决定整块聚合区是否渲染（全空不占位） |

**备注**：

- 原先「挂载即打开、卸载即销毁」；现在使用 `feedViewCache.ts` 的 `SearchSnapshot`（key `feed:search:<userId>`）缓存 query/结果/head/分页游标/滚动位置：从结果进入详情再返回同步恢复结果与滚动并跳过重搜。发起新搜索、清空关键词或从搜索返回时主动删除该快照，重新打开仍是热词页。
- **搜索缓存仅在未提交状态清空**：保存逻辑在 `!submitted` 时删除快照，避免空结果缓存覆盖。
- `list_id` 语义同推荐流：**一次搜索换新 UUID，翻页复用同一个**；换新的时机搞错会「翻来翻去都是第一页」。
- 热词 `icon === 2` 是活动/专题，用主色描边区分。
- 点作者/点内容都是**压栈**（不是「先关搜索再开详情」）—— 返回键逐层回退。
- **顶部聚合区（`head`，2026-12 补）**：`search/item` 的响应里除 `list` 外还有
  `head`（`characterList` / `tagList` / `bannerList` / `activityList` /
  `userList` / `headlineList`）。早先前端只读 `list`，于是搜「刻俄柏」时官方
  客户端顶部那张干员卡（立绘 + 星级 + 子职业 + 详情入口）在本应用里完全不存在
  —— 用户报的「搜索的推荐没有实现」就是这块。
  - 只在**第一页**取（翻页也带同样的 `head`，重复渲染没有意义），换关键词时
    清空（属于上一次搜索）。
  - 只在**有结果**时渲染：`head` 是为关键词服务的补充信息，关键词一条都没搜到
    时它不该单独占一屏。
  - `characterKv` 是 1841×546 的**宽幅立绘**（`w-64` 横滑卡片 + 下缘渐变压字），
    ⚠️ 不能套 `coverAspect()` 的封面比例。
  - `rarity` 是数字 0–6，用 `"★".repeat()` 前必须夹到 `[0, 6]`。
  - 点干员卡 → `openInAppBrowser(character.link)`（**同步函数**，不要 `await`/`void`）；
    点话题胶囊 → 用话题名 `runSearch()` 再搜一次（与热词胶囊同一行为）。

## `src/components/feed/feed-user-profile-view.tsx`
**职责**：作者主页**整窗视图**：背景图 + 头像 + 创作者标签 + 简介 + 计数（获赞/收藏/评论/关注/粉丝）+ 游戏等级 + **关注按钮** + **「作品 / 合集」双 Tab**（作品瀑布流 / 合集等宽网格）。
**导出**：`FeedUserProfileView`（props: `authorId` / `userId` / `onBack` / `onOpenEntry` / `onOpenAuthor?` / `onOpenVolume?` / `onOpenLink?` / `origin?`）。`origin` 是头像的共享元素起点；`onOpenVolume` 不传则合集卡不可点；`onOpenLink` 不传则简介里的链接直接开内置浏览器。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `USER_ITEMS_PAGE_SIZE` / `LOAD_MORE_MARGIN` | feed-user-profile-view.tsx:45 / 47 | 作品**每页必须是 10**（传 20 会 HTTP 400 + `code=10001 参数错误`，整页作品为空）；触底余量 `600px`（视图内滚动，不需要整页那种 1.5 屏） |
| `FeedUserProfileView` | feed-user-profile-view.tsx:97 | 拉主页 + 第一页作品；关注乐观更新 + 失败严格回滚（粉丝数同步 ±1，接口不回新计数）；作品区复用 `FeedCard`；合集 Tab **懒加载**（首次切过去才请求，`VOLUME_PAGE_SIZE` = 20） |

**备注**：

- 顶栏悬浮在背景图上，外层渐变压暗层是 `pointer-events-none`（不挡底下的滚动），**顶栏那一行必须单独恢复 `pointer-events-auto`** —— 该属性会继承，整条设成 `none` 时返回键点了完全没反应。
- **整块资料区是一层 `lg-material-flat`**（2026-12 修，原先无材质 → 真玻璃 → `-flat`）：昵称 / 简介 / 等级胶囊 / 统计行直接压在壁纸上的话，浅色主题下几乎读不出层级，所以需要材质。材质挂在「背景图 + 头像行 + 昵称简介 + 统计行」的**共同外壳**上，而不是头像行那一层 —— 三段是并列兄弟，各挂一次就是 3 张卡；外壳一张整片更连续，统计行的 `border-b` 也正好落在里面。背景图盖在 `::before`（`z-index:-1`）之上，观感等同「只有下半部分有材质」，上半部分本来就被不透明的图挡住。
  - **为什么是 `-flat` 不是 `.lg-material`**：头像行里有 `GlassButton`（关注），它的 `.lg-control::before` 自带一层 backdrop-filter —— 宿主再挂真模糊就是两层嵌套（违反 globals.css 的 nesting 禁令），观感是「糊上再糊一遍」。资料区上面压着不透明背景图、下面是大字号信息，透不透出壁纸肉眼看不出差别，所以这个取舍没有观感代价。判据与完整清单见 [pages_core.md](pages_core.md) 的「材质在卡片上」一节。
  - ⚠️ 外壳是**材质宿主**，所以滚动必须留在外面那层 `overflow-y-auto`（:596），外壳只挂 `relative`。
  - ⚠️ 头像包裹 div 上的 `flip-in-fallback` 会动 `opacity`，但它是**子元素**且里面没有材质，只影响自己那段动画，不会让外壳退化成实色。
- 统计行**不含「作品数」**：`userRts.pub` 对官方号与普通号都是 0，真实数量接口只给 `hasMore` 翻页。
- 点赞/收藏在这个视图里维护**自己那份**列表状态：主页的作品与页面级列表不是同一份数据，只转发点击会出现「点了没反应」。
- **快照恢复**：`ProfileSnapshot`（key `feed:profile:<userId>:<authorId>`）缓存资料中心/作品/合集/当前 Tab/游标/滚动位置；从详情返回时同步恢复并跳过首次资料与作品请求，`useLayoutEffect` 还原滚动；恢复态下作者重置 effect 也按 `restoredAuthorRef` 跳过，避免清空缓存内容。
- `authorId` 是社区用户 ID，**不是** `share.link` 里的 `imUid`。
- 有等级（`level > 0`）的游戏才展示 —— 抓包里 `Lv0` 表示「没玩过」。
- 关注按钮的图标是 morphicons 的**加号 ⇄ 勾**形变（`startContent` 里的 `MorphIcon`，`Plus`/`Check` 来自 `lucide`，`spring="snappy"`）。两个状态必须共用**同一个** `MorphIcon` 实例、只换 `icon` prop —— 若写成 `following ? <Check/> : <Plus/>` 两个不同元素，React 会重挂载，正向/反向形变都会退化成硬切。
- **合集区用等宽网格而不是瀑布流**：合集封面是统一方图（`aspect-square`），参差反而让标题对不齐；作品封面比例各异，才需要瀑布流。
- **`volumeSessionRef` 必须与作品的 `sessionRef` 分开**：切 Tab 会让作品补页的在飞请求被判成旧会话；共用一个栅栏的话「切到合集再切回来，作品就翻不动了」。
- 简介走 `CollapsibleText`（`lines={4}`，`max-w-2xl` 限宽）：超过 4 行折叠并给展开/收起，
  里面的 `http(s)` 链接可点。`onOpenLink` 由 `media-feed.tsx` 传
  `openNotificationLink`，因此 `https://www.skland.com/article?id=…` 会**改走应用内
  帖子详情**而不是内置浏览器。

## `src/components/feed/feed-segmented.tsx`
**职责**：feed 内通用的**分段胶囊**（互斥单选），替代各视图里各自手写的 Tab 条。
**导出**：`FeedSegmented<T extends string | number>`（props: `options: {value, label, dot?}[]` / `value` / `onChange` / `ariaLabel` / `className?` / `size?` / `variant?`）、类型 `FeedSegmentedSize`、`FeedSegmentedVariant`。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `FeedSegmented` | feed-segmented.tsx:92 | `variant="solid"`（默认）：选中 `lg-control lg-solid bg-primary text-primary-foreground`，未选中 `lg-control lg-glass-interactive border-separator/70 text-muted`；`dot` 用于「有新内容」的小圆点。容器类名用 **`cn()`（tailwind-merge）** 合并默认 `flex flex-wrap items-center gap-1.5` 与 `className`，因此调用方传 `flex-nowrap` / `items-stretch` / `gap-1` 可可靠覆盖默认项（窄屏横向滑动 chips 依赖 `flex-nowrap`） |
| `FeedSegmentedSize` / `SEGMENTED_SIZE` | feed-segmented.tsx:49 / 51 | 尺寸档：`md` = `px-2.5 py-1 text-[11px] font-medium`（工具条常规档），`lg` = `px-4 py-2 text-[13px] font-semibold`（**页面级主开关**） |
| `FeedSegmentedVariant` | feed-segmented.tsx:77 | 强调档：`solid`（默认，主开关）/ `subtle`（**次级筛选**：选中浅主色底 `bg-primary/15`）。`subtle` 按钮不各自加 `lg-control`；需要整组磨砂时可经 `className` 给容器加一个 `lg-control`，共享单层 `backdrop-filter` |

**备注**：容器用 `role="group"` + 每个按钮 `aria-pressed`，**刻意不用 `role="tablist"`** —— 这些分段切换的是同页内的数据段，没有配套的 `role="tabpanel"` 与方向键语义，声明成 tablist 会让读屏器期待一套并不存在的键盘交互。

- **尺寸与强调档是配套的两根杠杆**：`size` 管「多大」（主开关 vs 次级筛选），`variant` 管「多强调」（实底主色 vs 浅主色底）。首页工具条两者同时用上才有清晰层级。
- `subtle` 档的 hover 底色由 `lg-hoverable` 提供（改宿主 `background-color`），所以按钮的 transition 里**必须**包含 `background-color`，否则 hover 底色是「啪」地一下出现。

## `src/components/feed/feed-notifications-view.tsx`
**职责**：消息中心**整窗视图**：`互动提醒`（最新消息 + 互动统计卡）+ `活动中心`（按游戏筛选的通知列表，触底翻页）。
**导出**：`FeedNotificationsView`（props: `userId` / `onBack` / `onOpenLink`）、`parseNotificationLink(link)`。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `ACTIVITY_PAGE_SIZE` | feed-notifications-view.tsx:25 | **20** —— `notification/activity/list` 的服务端上限 |
| `LOAD_MORE_MARGIN` | feed-notifications-view.tsx:27 | 触底提前量 `600px`，与作者主页一致 |
| `ACTIVITY_GAMES` | feed-notifications-view.tsx:30 | 分段值 `[0,1,2,3]`；`0` = 全部，**不传 `gameId` 参数** |
| `UNREAD_BUCKETS` | 约 40 | `FeedUnreadCount` 里六个「消息分组」与其文案 key 的对应表（`system` / `creator` / `activity` / `news` / `income` / `notification`），顺序即展示顺序 |
| `FeedNotificationsView` | 约 100 | 两段 `FeedSegmented`；互动段用 `fetchSklandUnreadLatest`（而非 `count`，同构但多带 `latestMessage`）；活动段用 `IntersectionObserver` 翻页 + 会话栅栏 |
| `unreadSessionRef` | 约 135 | **未读请求自己的**会话栅栏。与 `activitySessionRef` 分开：两者端点不同、时机不同，共用一个计数器会让刷新活动列表把未读的序号顶掉；没有它会串号，切账户时旧账号的未读与「最新消息」会画在新账号上 |
| `latestMessages` | 约 310 | 把各分组的 `latestMessage` 摊平并按 `id` **去重**（seq 309 里 `notificationUnreadCount` 与 `notificationNewsCenterUnreadCount` 是同一条消息 `id="1149"`，不去重会并排两张一样的卡） |
| `parseNotificationLink` | 约 722 | `skland://detail?id=` → `{itemId}`；`skland://web?url=` → `{url}`；`skland://rn?moduleName=` → 见备注；站点**帖子网页版**（`skland.com/article?id=<数字>`，经 `sklandArticleId`）→ `{itemId}`；其余裸 `http(s)` → `{url}`；其它 → `null` |

**备注**：

- 🔴 **判空必须两个条件同时成立**：`interactionTotal === 0 && latestMessages.length === 0`
  才显示 `EmptyState`。原来只看 `interactionTotal`，而服务端的互动计数在多数账号上
  是五个 0 —— 于是系统消息、创作消息、活动通知明明都有内容，整页却显示「暂时没有
  新消息」（用户报的「消息中心空白没有获取到消息」）。
- 🔴 **`unread/count` 的 `total` 字段只统计互动**，不能当角标来源（见 `types/feed.ts`
  的 `unreadTotalCount()` 与 `docs/feed_api.md` §13.1）。
- **最新消息排在统计卡上方**：那是用户真正想看的东西；统计卡在互动全 0 时**整块
  不渲染**（五张「暂无」不传递信息，只会让页面显得是空的）。
- 互动段的统计卡是 **`lg-material-flat`**（无模糊）而不是玻璃：网格里数量会随接口变化，`backdrop-filter` 的观感差异极小而代价明显。
- **活动列表懒加载**：默认落在互动段，用户只关心「有没有人赞我」时不该白打一次带设备指纹的签名请求。用 `userId:gameId` 作已加载标记，来回切 Tab 不会把翻了几页的列表清空重来。
- 🔴 **两个请求各有一把栅栏**：`loadUnread` 用 `unreadSessionRef`、`loadActivities` 用
  `activitySessionRef`，且**失败分支也在栅栏之后** —— 否则切账户时旧响应会把
  `unread` 写成上一个账号的（哪怕那是一次失败，也会把新账号的状态清成「失败」）。
  组件外层的 `key` 带 `userId`（见 `pages_core.md` 的 `FeedView`），这里是纵深防御。
- 封面是 `RemoteThumb`（`h-16 w-24`）；没有封面时用 `assistant.avatarUrl` 补位，而不是留空框。
- 活动时间窗（`activityStartAtTs ~ activityEndAtTs`）与 `createdAtTs` **类型不同**（前者字符串、后者数字），展示前都走 `toCount()`。
- `onOpenLink` 允许返回 `Promise`：`skland://detail` 要先换成完整条目才能进详情视图，这一步是异步的。
- **`https://www.skland.com/article?id=…` 也算「可进详情」**：`parseNotificationLink`
  在 http(s) 兜底**之前**先过 `sklandArticleId()`（`utils/textLinks.ts`），命中的
  `id` 与 `skland://detail` 走同一条 `{ itemId }` 分支。这条分支的触发源是**简介里
  用户手打的链接**（作者主页 / 合集详情经 `onOpenLink` 转发过来），不是通知的
  `link` 字段。
- **`skland://rn?moduleName=` 是第三种深链**（2026-12 补）：实测有
  `AccountPendantEditor`（头像挂件编辑）、`Toolbox`（工具箱）。本应用没有对应
  的 RN 页面，`Toolbox` 换出网页版
  （`https://game.skland.com/arknights/tools?header=0&gameId=<id>`）交给内置浏览器，
  其余**返回 `null`** → 卡片渲染成**禁用态**（而不是埋一个点了没反应的按钮）。

## `src/components/feed/feed-relation-view.tsx`
**职责**：**关注 / 粉丝用户列表**整窗视图（`GET /api/v1/relation/list`）。
**导出**：`FeedRelationView`（props: `userId` / `onOpenAuthor?` / `onBack`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `LOAD_MORE_MARGIN` | feed-relation-view.tsx:23 | 触底提前量 600px（整窗视图内部滚动） |
| `FeedRelationView` | 约 59 | 分段胶囊切「关注 / 粉丝 / 互关」（`kind` 1/2/3），`RELATION_PAGE_SIZE`（=10）分页 + `IntersectionObserver` 触底；内部 `overflow-y-auto scroll-touch` |
| `avatarRefs` / `registerAvatar` / `handleOpenAuthor` | 约 92 | 头像元素登记表：打开作者主页时把**头像元素**交给页面层（共享元素缩放动画的起点）。⚠️ 不用 `data-*` 选择器回头查 DOM —— 列表重排后同一个选择器可能已经指向别的行 |
| `visibleIds` / `visibleIdsRef` | 约 124 | **当前在视口内的行 id 集合**（含 20% 余量）。决定该行用真玻璃还是 `-flat`，见下方备注 |
| `scrollRef` / `rowObserverRef` / `observedRowsRef` | 约 127-131 | 观察器与行登记表：`root` = 列表滚动容器，`rootMargin: "20% 0px"` |
| `handleToggleFollow` | 约 308 | 行内「关注 / 已关注」按钮。**乐观更新 + 失败严格回滚**（`relation/change` 不返回新状态，本地翻转是唯一真相） |
| `title` / `emptyTitle` | 约 340 / 346 | 视图标题与空态文案，按 `kind` 变。两者**共用同一份来源** —— 分段标签与空态文案必须一致，否则切到「粉丝」却显示「关注列表为空」 |

**备注**：

- 🔴 **「关注流」与「关注列表」是两件事**：关注流（`/api/v2/feed/index`）是**内容**，
  在 `pages/media-feed.tsx` 的「关注」Tab 里；本视图是**用户**
  （`/api/v1/relation/list`），是头部图标按钮进入的独立页面。官方网页版也把
  它们分成 `/follow` 与 `/profile/follows` 两个页面。
- **每一行是一张真毛玻璃卡片**：视口内用 `.lg-material`（真
  `backdrop-filter`），与数据页的卡片（`GlassCard`）、post 页的正文卡/评论卡
  同一档材质 —— 壁纸的光斑要**被模糊**后透出来。
  - ⚠️ **不能用 `.lg-material-flat` 冒充**：`-flat` **没有** `backdrop-filter`，
    只是「同族观感」的**半透明实底**（实度更高），透不出背后的壁纸。用户看到
    的是「半透明纸片」，与数据页 card 背景不是同一种材质。
    详情页的作者行踩过同一个坑并已改掉（见 `feed-detail-view.tsx` 的作者行
    注释）：它曾是 `-flat`，改成真玻璃时行内关注按钮从 `primary`/`secondary`
    换成了**无玻璃底的 `ghost`** ——「宁可让按钮换变体，也不让作者行退回无
    模糊，因为它看起来像半透明纸片，整页的玻璃基调就垮了」。这里是同一处理。
  - **视口外的行退回 `-flat`**：这份列表能翻页、条目永不卸载，全量挂真玻璃
    就是几百个活的合成层（推荐流瀑布流当初正是这样把合成内存顶到数百 MB 的，
    见 `globals.css` 末尾「性能预算」）。按视口分档后，真玻璃实例数与数据页
    同量级（一屏几行到十来行），滚动时进出视口的行随之切换材质。
  - `rootMargin: "20% 0px"` 是让切换发生在行**还没进入视口**时 —— 否则快速
    滚动会看到「纸片 → 玻璃」的硬切突变。
  - ⚠️ 行内的「关注」按钮用 `variant="ghost"`（**不带玻璃底**）：卡片本身是材质
    宿主，按钮再挂 `lg-control`（也有 backdrop-filter）就是嵌套两层模糊 ——
    globals.css 明令禁止（`backdrop-filter` 元素互为祖先不得超过一层）。
- **取关成功后**不移除那一行 —— 服务端的关系变更不影响「关注列表」这个快照的
  语义（官方也不会因为取消关注就把人从列表里删掉）。移除会让整列重排，用户
  反而看不出操作是否生效。改为把按钮翻回「关注」。
- `userRts` **只有 `follow` / `fans` 两个键**且是**字符串**数字 —— 必须走
  `toCount` 再 `useCompactCount`，直接渲染会显示 "16389" 而不是 1.6万。

## `src/components/feed/feed-collection-view.tsx`
**职责**：我的收藏**整窗视图**：收藏内容的瀑布流 + 游戏筛选 / 排序 / 关键词搜索 + 取消收藏。
**导出**：`FeedCollectionView`（props: `userId` / `onBack` / `onOpenEntry` / `onOpenAuthor?`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `CollectionSort` / `COLLECTION_GAMES` | 约 30 / 42 | 排序 `"newest"` / `"hottest"`；游戏筛选项 `[0,1,2,3,4,100]`，`0` = 全部（**本地哨兵值，不下发到接口**） |
| `FeedCollectionView` | 约 62 | `COLLECTION_PAGE_SIZE`（=10）分页 + `IntersectionObserver` 600px 触底；内部 `overflow-y-auto scroll-touch`（整窗视图自己滚） |
| `visibleItems` | 约 330 | 游戏筛选 + 关键词 + 排序，全部 `useMemo` 本地完成（见备注）；`masonryItems` 由它派生 |

**备注**：

- 🔴 **筛选只能在前端做**：`GET /api/v2/action/list` 在抓包里**只出现过四个参数**
  （`action=21` / `subjectId` / `pageToken` / `pageSize=10`），从来没有
  `sortType` / `gameId` / `keyword`。给签名原文加一个未验证的参数会拿到
  `code=10001`，那会计入失败计数并让**整个账号的 API 停 120 秒** —— 为排序付
  这个代价明显不划算。分页仍走服务端。
- **游戏筛选取 `entry.item.gameId`**（`FeedEntry` 本身没有 `game` / `cate` 字段，
  那两个只有作者作品列表 `user/item/list-v2` 才带）。
- **排序在过滤后的副本上做**：`items` 必须保持服务端顺序，否则取消收藏后的移除、
  以及「加载更多」追加的新页都会落在错位置。
- **关键词匹配**标题 + 正文段落（`documentParagraphs`）+ 作者昵称 + 话题名。
  正文在列表页通常为空（`document` 只有详情接口才带），实际以标题和作者为主。
- **必须提示「显示 N / 已加载 M 条」**（`collection_filter_hint`）：收藏是分页的，
  用户搜不到某条很可能只是还没翻到那一页。UI 上另外给「清除筛选」按钮。
- 工具条只在**列表有内容**时出现：空收藏时给一排筛选项，点了不会有任何变化。
- **「筛选后为空」与「空收藏」是两个 `EmptyState`**，共用一段文案会让人以为
  收藏被清空了。
- **取消收藏是「成功后才移除」**，不是乐观移除：列表里都是已收藏项，乐观移除失败时会「消失又回来」，整列重排两次比等一下更刺眼。失败只回滚按钮状态。
- 移除后在底部给 `role="status"` 的说明行（`collection_remove_hint`，4 秒自动收起），让用户知道「不是我点错了」。
- 点赞/收藏在本地维护自己那份列表状态（同作者主页），因为收藏列表与页面级列表不是同一份数据。
- **快照恢复**：`CollectionSnapshot`（key `feed:collection:<userId>`）缓存已加载条目/翻页游标/游戏筛选/排序/关键词与输入框/滚动位置；返回时同步恢复并跳过首屏请求，`useLayoutEffect` 还原滚动；恢复时保持 `loaded` 为真，避免写回空快照。

## `src/components/feed/feed-volume-view.tsx`
**职责**：合集详情**整窗视图**：头区信息卡（封面/标题/简介/条数·浏览·收藏/收藏按钮/作者）+ 条目瀑布流。
**导出**：`FeedVolumeView`（props: `userId` / `volumeId` / `onBack` / `onOpenEntry` / `onOpenAuthor?` / `onOpenLink?`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `FeedVolumeView` | feed-volume-view.tsx:62 | 两份数据：`fetchSklandVolumeInfo`（头区，**无 list 包装**）+ `fetchSklandVolumeItems`（条目，`VOLUME_PAGE_SIZE`=20 + 触底翻页） |

**备注**：

- 封面用服务端给的 `volume.avgHue` 铺底：`RemoteThumb` 加载前是空框，没有封面的合集（服务端允许）会永远空着 —— 色块看起来是「有设计感」而不是「图挂了」。
- 收藏按钮 `aria-pressed` 表达状态，实底/玻璃底区分已收藏与未收藏；**写操作只由点击触发**，乐观更新 + 失败回滚。
- `volume.cover.width`/`height` 是**数字**（`item` 封面的同名字段是字符串），前端类型已收敛为 `string | number`。
- 作者按钮把头像元素当共享元素起点传给 `onOpenAuthor`（点击那一刻取，弹栈回来时它还在原位）。
- 合集简介是 `CollapsibleText`（`lines={3}`）：原来写死 `line-clamp-3` 且**没有展开
  入口**，超过三行的简介等于永久丢失；现在溢出才给「展开 / 收起」，链接同样可点。
- **头部卡是 `lg-material-flat`**（2026-12 定稿）：实例数上它够格走真玻璃（整页只有这一块，不随翻页增长），但底行的**收藏按钮是 `lg-control`**，其 `::before` 已带一层 backdrop-filter —— 宿主再挂 `.lg-material` 就是两层嵌套模糊，违反 nesting 禁令。`-flat` 是同族材质（少一层实时模糊、实度高 14%），卡片本来就盖着封面图与大字号标题，透不透出壁纸看不出差别。滚动仍在外面那层 `overflow-y-auto`，头部卡自己只挂 `overflow-hidden`（纯裁切不建 backdrop root）。
- **快照恢复**：`VolumeSnapshot`（key `feed:volume:<userId>:<volumeId>`）缓存头区 `detail`/条目/翻页游标/滚动位置；返回时同步恢复并跳过同 `userId:volumeId` 的详情与条目首屏请求，`useLayoutEffect` 还原滚动；键不一致时清除恢复标记并按正常流程加载。

## `src/components/native-tooltip-host.tsx`
**职责**：全局原生 `title` 提示框拦截器。捕获阶段监听 `document` 的 `mouseover`/`mouseout`，在指针进入时临时摘除祖先链上的 `title`（阻止 WebView 系统白框黑底气泡），并用 `GlassTooltip` 同款 `TooltipPanel` 渲染玻璃气泡；离开该元素、指针离开窗口或窗口失焦时把 `title` 原样写回。无需给每个按钮包一层会改变 flex/grid 布局的 `GlassTooltip` 容器，也覆盖第三方透传与插件动态注入的 `title`。`iframe` 的 `title` 属无障碍名称，不摘除。
**导出**：`NativeTooltipHost`
**主要依赖**：`@/components/ui/tooltip`（`TooltipPanel`、`anchorOf`、`TOOLTIP_EXIT_MS`）、`@/hooks/useMediaQuery`（`useSupportsHover`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `SHOW_DELAY_MS` | native-tooltip-host.tsx:12 | 首次悬停弹出延迟 260ms（扫过图标不连闪）；浮层已展开时跨元素移动立即切换内容并重播入场 |
| `variantOf` | native-tooltip-host.tsx:24 | 读取触发元素的 `data-tooltip-variant`（`glass`/`clear`/`media`，非法值回退 `glass`） |
| `NativeTooltipHost` | native-tooltip-host.tsx:43 | 渲染 `null` 或 `TooltipPanel` 门户。显式 `data-tooltip` 也可作为提示文本（优先级低于同元素 `title`）。挂载于 `src/provider.tsx` 与 `src/tray-panel.tsx`（托盘整独立 webview）；触屏（`useSupportsHover() === false`）不启用。监听点击（`pointerdown`）、滚动（捕获）、缩放立即收起气泡 |

**备注**：
- 与 `GlassTooltip` 分工：纯文本 `title` 直接交给本宿主全局替换；需要富文本内容、键盘聚焦弹出或不希望移除 `title` 语义时，仍用 `<GlassTooltip><…/><GlassTooltip.Content>…</GlassTooltip.Content></GlassTooltip>`。
- 退出动画遵循全站浮层标准：`lg-float-out-sm` 播完（`TOOLTIP_EXIT_MS` = 190ms）再卸载，期间重新进入会取消卸载定时器。

## `src/components/ui/account-avatar.tsx`
**职责**：账户头像组件，图片加载失败时回退为首字母占位符；`src` 变化（如重新登录后换成新头像）时自动重试。
**导出**：`AccountAvatar`
**主要依赖**：`react`（`useState`）、`@/utils/imageLoader`（`Img` 图片组件）、`clsx`

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `SIZE_CLASS` | account-avatar.tsx:12 | size → 宽高/字号映射（xs 32px ~ xl 80px） |
| `AccountAvatar` | account-avatar.tsx:20 | 主组件。关键 props：`src`（可选图片地址）、`alt`（必填，兼作回退首字母来源）、`size`（`xs/sm/md/lg/xl`，默认 `md`）、`className` |

**备注**：失败回退用 `failedSrc` 状态记录失败地址（`onError` 时 `setFailedSrc(src)`），`failedSrc === src` 才显示 `alt` 首字母大写；`<Img key={src}>` 在地址变化时重新挂载。**不要**再在 `onError` 里直接改父节点 `textContent`：那会把 React 管理的 `<img>` 节点摘掉，之后即使拿到新头像也再也渲染不出来。图片类名固定带 `avatar-feather`。原先的 `showActiveIndicator`（右下角绿色激活圆点）已随「切换账户」弹窗改用行尾 `ACTIVE` 徽章表达选中态而移除。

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
**导出**：36 个图标组件 + `StatusDot`（行号以文件实际为准，下表为定位参考）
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
| `LoadingIcon` | app-icon.tsx:60 | 加载圆环（`LoaderCircle`，配 `animate-spin` 使用） |
| `AlertTriangleIcon` | app-icon.tsx:61 | 警示三角（警告条 / 风险提示） |
| `ShieldCheckIcon` | app-icon.tsx:62 | 盾牌勾选（权限授权弹窗、沙箱说明） |
| `CpuIcon` | app-icon.tsx:63 | 芯片（原生插件权限） |
| `EyeIcon` | app-icon.tsx:85 | 眼睛（浏览数 / 可见性），feed 合集详情的「浏览」计数用 |
| `StatusDot` | app-icon.tsx:87 | 状态圆点。props：`tone`（`success/warning/danger/default`）、`pulse`（默认 `false`，`animate-ping` 光晕）、`size`（`sm 8px / md 12px / lg 16px`，默认 `md`）、`className` |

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

## `src/components/ui/collapsible-text.tsx`
**职责**：纯文本的「超行折叠 + 链接识别」显示块 —— 超过 `lines` 行时折叠并给「展开 / 收起」，`http(s)://` 片段渲染成可点按钮。
**导出**：`CollapsibleText`、`CollapsibleTextProps`
**主要依赖**：`react-i18next`（`messages.expand` / `messages.collapse`）、`@/components/ui/app-icon`（`ChevronDownIcon`）、`@/stores/inAppBrowser`（`openInAppBrowser`，无 `onOpenLink` 时的兜底）、`@/utils/textLinks`（`splitTextLinks`）、`@/utils/logger`（`logError`）、`@/lib/utils`（`cn`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `TextLinkSegment`（在 `textLinks.ts`） | textLinks.ts:21 | `{ text, href? }`，`href` 缺省即纯文本 |
| `CollapsibleTextProps` | collapsible-text.tsx:55 | `text`（必填，`\n` 经 `whitespace-pre-wrap` 保留）、`lines?`（默认 3）、`className`（正文样式，**可见块与标尺共用**）、`containerClassName`（限宽加这里，见备注）、`onOpenLink?`、`linkify?`（默认 true） |
| `handleLink` | collapsible-text.tsx:98 | 先 `stopPropagation`（简介常被整块可点容器包着），有 `onOpenLink` 就上抛，否则 `openInAppBrowser` |
| `renderContent` | collapsible-text.tsx:115 | 按 `splitTextLinks` 结果逐段渲染；链接是 `<button>`（**不能 `<a>` 套在按钮里**，见 `feed-detail-view.tsx:312`） |
| `collapsedHeightRef` | collapsible-text.tsx:95 | 最近一次**折叠态**量到的可见高度（展开后自身量不出来，靠它判断还值不值得收起） |
| `CollapsibleText` | collapsible-text.tsx:74 | 折叠用内联 `-webkit-line-clamp`（Tailwind 的 `line-clamp-*` 是静态值，行数要可配）；`useLayoutEffect` + `ResizeObserver` 量溢出 |

**备注**：

- 🔴 **溢出检测靠「标尺节点」而不是 `scrollHeight`**：`-webkit-line-clamp` 会把超出行数的内容不参与布局地裁掉，`scrollHeight` 是否反映真实高度各引擎不一致，直接拿它判断会出现「永远不显示展开按钮」或「永远显示」。所以额外渲染一份**不加 clamp、绝对定位、`opacity-0`** 的同内容块当标尺，比它的 `scrollHeight` 与折叠块 `clientHeight`。
- 🔴 **标尺必须 `inert`**：它内部也有可点链接（`<button>`），不进无障碍树、不能被 Tab 走到，否则读屏器会把同一段简介念两遍、键盘用户会撞进一层看不见的按钮。
- `lines` 不可用 Tailwind 类名拼（`line-clamp-${n}` 会被 JIT 扫不到），一律内联样式。
- 🔴 **限宽（`max-w-2xl` 之类）必须放 `containerClassName`，不能放 `className`**：`className` 同时作用于可见块与标尺，而标尺是 `absolute inset-x-0` 相对外层铺满的 —— 限宽写在 `className` 上只会缩可见块，标尺仍按外层宽度排版、折行更少，量出来的「展开高度」偏小，长简介会**永远判定为不溢出**（作者主页就是这么踩到的）。
- 文字换人（切到另一个作者）时用 `useEffect` 收回展开态；`ResizeObserver` 在窗口拉宽后重新量，避免「已经不溢出了还挂着收起」。
- 没用到的 `LinkRun` / `ASSET_CLASS` 那一套留在 `feed-rich-text.tsx`：那边吃的是 `FeedInlineRun`（服务端已标好的行内元素），这里是纯文本猜链接，两条路径的输入形状不同，不强行合并。（`ASSET_CLASS` 现在只是表情真图加载不出来时的兜底胶囊。）
- `account.tsx` 的账户简介（`skland_bio`）也用它（`lines={4}`，不传 `onOpenLink`）。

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
**职责**：全局提示统一入口，写入消息队列（标题栏弹窗与消息中心统一展示）。
**导出**：`pushGlobalAlert`
**主要依赖**：`@/utils/messageStore`（`addMessage`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `GlobalAlertTone` | global-alert.tsx:3 | tone：`success/danger/warning/default`，映射到消息类型 `info/warn/urgent` |
| `pushGlobalAlert` | global-alert.tsx:13 | `(tone, message)`，调用 `addMessage({ type, title: message, tag: "global-alert:<tone>:<message>" })`；同文去重并进入弹窗队列 |

**备注**：已移除 `GlobalAlertHost` 与独立浮层；`Provider` 不再挂载 Host，所有提示统一走 `messageStore` 队列。
## `src/components/ui/global-error-fallback.tsx`
**职责**：应用根级 ErrorBoundary 的整页兜底（全屏错误页 + 可能原因/建议 + 复制/导出/打开日志/重载/退出）。
**导出**：`GlobalErrorFallback`
**主要依赖**：`react`（useMemo）、`react-i18next`、`@tauri-apps/api/core`（`invoke("app_quit")`）、`@/components/crash-report-host`（`CrashDetails`/`CrashActionBar`）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `GlobalErrorFallback` | global-error-fallback.tsx:11 | props：`error: Error`；用 `CrashReport` 包装后渲染 `CrashDetails` 与 `CrashActionBar`（primary=重新加载、危险按钮=退出应用） |

**备注**：导出诊断日志与打开日志目录由 `CrashActionBar` 统一实现；该组件位于 `Provider` 的 ErrorBoundary 外层兜底中，提示统一写入消息队列。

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
| `Backdrop` | modal.tsx:83 | 全屏遮罩 `lg-scrim z-[100]`（黑 35% + 轻模糊），**入场用 `lg-backdrop-in`（渐显背景色，不是 opacity 淡入）**——它是 `Dialog` 的父元素，用淡入会让内部玻璃在入场期间发虚；`isDismissable` 时 mousedown 点击自身关闭。**窄屏（`useIsBelowSm`）改为 `items-end` 底部对齐**（底部抽屉贴底）。同时通过 `DismissCtx` 把 `isDismissable` 传给 `Container` |
| `Container` | modal.tsx:117 | 定位与宽度容器，`placement` 决定上下对齐。**窄屏改为底部抽屉容器**（`px-0 pt-8` + `items-end justify-center`），不再套 `CONTAINER_SIZES` 的 max-width。⚠️ 自己也挂了 `onMouseDown` → 判 `target === currentTarget` 后 `close()`：它是 `w-full` 铺满遮罩的，视觉上的「弹窗外面」全在它里面，只在 `Backdrop` 上判断会让外点毫无反应（见下方备注） |
| `Dialog` | modal.tsx:152 | `role="dialog" aria-modal="true"`，`lg-float-in lg-regular rounded-2xl`（入场：`translateY(24px)+scale(0.96)` → 1，阴影同步扩散，slow 档）。**窄屏改用 `.mobile-sheet` 类**（顶部两角圆角、贴底、内部纵向滚动），不再 `rounded-2xl`。支持 `onPointerMove`（feed 详情用它做「鼠标一动悬浮标题栏就回来」） |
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

- ⚠️ **「点弹窗外面关闭」必须同时挂在 `Backdrop` 与 `Container` 上**：`Container` 是 `w-full`（窄屏还 `h` 铺满）铺开在遮罩里的，负责居中/底部对齐 —— 所以视觉上的「弹窗外面」其实全都命中在容器身上，`e.target` 永远不会是遮罩自己，只写 `Backdrop` 的 `e.target === e.currentTarget` 会让外点毫无反应。
  两个组件通过 `DismissCtx`（`ModalCtx` 旁边新增的浅层 context）共享 `isDismissable`：`Backdrop` 声明，`Container` 在自身留白被 mousedown（`target === currentTarget`，即没点在卡片里）时 `close()`。冒泡到遮罩时 `target` 已变成容器，遮罩自己的判断自然不成立，所以不会双重关闭。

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

## `src/components/ui/mask-guide.tsx`
**职责**：通用蒙版高亮引导浮层。通过 `createPortal` 挂到 `document.body`：全屏遮罩阻挡点击，目标区域用超大面积 `box-shadow` 挖空高亮，并附一张带步骤计数、标题、描述与上一步/下一步/跳过按钮的说明浮层；支持 `placement` 指定相对方位（含四角内部停靠），`auto` 时自适应上下/左右避让并夹在视口内。供 `AppGuide` 使用。
**导出**：`MaskGuide`（命名导出）、类型 `MaskGuidePlacement`、接口 `MaskGuideLabels`、`MaskGuideStep`、`MaskGuideProps`。
**主要依赖**：`react`（useCallback/useEffect/useLayoutEffect/useRef/useState）、`react-dom`（`createPortal`）、`@/components/ui/glass`（`GlassButton`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `MaskGuideLabels` | mask-guide.tsx:12-18 | `stepOf`、`skip`、`back`、`next`、`done` 文案 |
| `MaskGuidePlacement` | mask-guide.tsx:20-29 | `"auto" \| "top" \| "bottom" \| "left" \| "right" \| "top-left" \| "top-right" \| "bottom-left" \| "bottom-right"` |
| `MaskGuideStep` | mask-guide.tsx:31-40 | `{ id, target: string \| (() => Element \| null), title, description, icon?, padding?, placement? }`（`padding` 默认 8，`placement` 默认 `"auto"`） |
| `MaskGuideProps` | mask-guide.tsx:42-50 | `{ step, index, total, labels, onBack?, onNext, onSkip }` |
| `findVisibleTarget` | mask-guide.tsx:72-82 | 目标为函数时取返回值；为选择器时遍历 `querySelectorAll`，返回首个可见的 `HTMLElement`（`isVisibleElement` 校验非零尺寸与非隐藏） |
| `computeBox` | mask-guide.tsx:91-101 | 将目标视口矩形外扩 `padding` 并夹在视口内（最小留 4px），返回高亮盒或 `null` |
| `MaskGuide`（export） | mask-guide.tsx:103-364 | 主组件：`update` 在挂载/rAF/250ms 定时器/resize/scroll(capture) 时重新计算高亮盒并做字段级去重；`useLayoutEffect` 量取浮层高度；`useEffect` 聚焦浮层并监听键盘（Esc 跳过、右箭头下一步、左箭头上一步） |
| 浮层定位与渲染 | mask-guide.tsx:183-362 | 按 `placement` 计算 `tooltipX/Y` 后渲染：`fixed inset-0 z-[10040]` 全屏阻挡层 → 有目标时渲染 `z-[10041]` 高亮框（`boxShadow: 0 0 0 9999px rgba(0,0,0,0.58)` 挖空，`rounded-2xl border-2 border-primary/80 transition-[left,top,width,height]`），无目标时退化为 `bg-black/55` 全屏遮罩 → `z-[10042]` 浮层（`lg-material rounded-2xl border border-separator/60 p-4 shadow-2xl`，`role="dialog" aria-modal="true"`） |

**备注**：
- **层级**：`z-[10040]` / `z-[10041]` / `z-[10042]`，高于常规弹窗与标题栏浮层（`z-[10005]` / `z-[220]`），低于崩溃提示宿主。
- **定位**：浮层宽度 `clamp(220, 340, viewport.width - 24)`，视口安全边距 `margin = 12`、间距 `gap = 14`。
  - `placement` 含 `-`（四个对角方位）：调用 `placeInsideCorner`，把浮层放在目标矩形**内部对应角**（内缩 `inset = 20px`）并夹回视口；`box` 为 `null` 时以整个视口为基准。
  - `placement` 为 `top/bottom/left/right`：按「首选方位 → `bottom` → `top` → `right` → `left`」顺序挑选第一个在视口内完整放下的方位（`candidates[k].fits`）。
  - `placement === "auto"`：无目标时居中；目标为高/宽占比超大区域（`height >= 60%` 视口高或面积 ≥ 55% 视口面积）时自动 `placeInsideCorner("bottom-right")`（不压住页头标题与右上角按钮）；普通目标按上下剩余空间放到目标上方或下方并居中。
- **交互**：全屏层拦截指针事件，引导期间不能操作底层界面；目标自身不接收点击（高亮框 `pointer-events-none`）。
- **可访问性**：浮层 `tabIndex={-1}` 且步骤切换时 `focus({ preventScroll: true })`；标题通过 `aria-labelledby` 关联；按 Esc 等同跳过。

## `src/components/ui/select.tsx`
**职责**：自定义下拉选择器（Portal 定位菜单），提供 `GlassSelect` 与薄封装 `Select`，并把「带头像的选项」收成可复用件 `SelectAvatar`。
**导出**：`Select`、`GlassSelect`、`SelectAvatar`、类型 `GlassSelectOption`、`GlassSelectProps`
**主要依赖**：`react`（useEffect/useRef/useState）、`react-dom`（`createPortal`）、`@/lib/utils`、`@/components/ui/app-icon`（`ChevronDownIcon`）、`@/components/ui/remote-thumb`（头像走磁盘缓存）

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `GlassSelectOption` | select.tsx:7 | `{ value, label, icon?, hint? }`。`label` 类型为 **`ReactNode`**（原为 `string`；字符串本身即合法 `ReactNode`，因此是向后兼容的类型放宽）。`icon` 是**选项前缀**（头像/图标），`hint` 是菜单行右侧的次要说明（触发器里不显示）。**头像请传 `icon` 而不是拼进 `label`** —— 触发器与菜单项共用同一段对齐逻辑，塞进 `label` 时两边各写一遍垂直居中，必然一个高一个低 |
| `GlassSelectProps` | select.tsx:30 | `value`（可 null）、`options`、`onChange(value)`、`className`、`placeholder`、`maxMenuHeight`（默认 288）、`highlightSelected`（默认 false，选中项加粗）、`size`（`"sm"` / `"md"`，默认 `md`）。`size` 同时影响**高度 / 字号 / 内边距 / 前缀图标尺寸**：`md` = `h-10 sm:h-9 text-sm`（36/36px、14px 字、20px 图标），`sm` = `h-9 sm:h-8 text-xs`（窄屏 36px / 桌面 32px、12px 字、16px 图标）。⚠️ **字号必须跟着档位走、不能写死在基础类**，且窄屏要用与 `GlassButton` 相同的 `h-9 sm:h-8` —— 两者不一致时并排放在工具栏里就是「高度一样、字一大一小」，看起来像尺寸错了 |
| `SelectLabel`（私有） | select.tsx:91 | 把 `label` 归一成 flex 行里的形态：字符串包 `min-w-0 flex-1 truncate`；`ReactNode` 只给 `min-w-0 flex-1`（**不加 `truncate`**，否则会把调用方自己那层 flex 的换行/省略策略一票否决）。两者都加 **`leading-tight`（1.25）** |
| `SelectIcon`（私有） | select.tsx:101 | 前缀图标容器：固定 `h-5 w-5`（`md`）/ `h-4 w-4`（`sm`）、`shrink-0`、`overflow-hidden`、`rounded-full` |
| `SelectAvatar`（导出） | select.tsx:130 | 头像选项件：有 `src` 时走 `RemoteThumb`（经 `download_image` 落盘缓存 —— 森空岛 CDN 不带 Referer 会拒绝），无 `src` 时显示昵称首字占位（纯色圆底，不转圈：下拉是弹出层，每次打开等小头像转圈会显得整条菜单在卡） |
| `GlassSelect` | select.tsx:148 | 触发按钮 + fixed 定位菜单（`z-[9999]`，按下拉框底部 `top = rect.bottom + 4`）；菜单宽度 `max(150, 触发器宽度)`。触发器是**一条** `items-center` 的 flex 行：`[图标] + label + [hint（仅菜单）] + 箭头`，文案**不再套第二层 flex**（多一层就多一个独立居中基准，行高不对称时头像与文字会各自偏一点）。**窄屏**：触发器高度 40px、选项行最小 44px；打开后按实际尺寸把菜单**夹进视口**（宽度收到 `100vw - 16px`、位置靠边对齐、底部越界时改为向上弹出） |
| `SelectProps` / `Select` | select.tsx:344 / 354 | 薄封装：回调取 `onValueChange ?? onChange`；**两者都不传时直接返回 null（不渲染）** |

**备注**：

- **「大小不对」的根因与修法**（2026-12）：`sm` 档的下拉框曾把 `text-sm` 写死在基础类里，
  而旁边同档按钮是 `text-xs` —— 高度一致、字号差 2px，并排放在一条工具栏里就是
  「这个控件大小不对」。同时下拉框只有 `h-8` 而按钮是 `h-9 sm:h-8`，窄屏（<640px）
  下还会再差 4px。现在两边共用同一条 `h-9 sm:h-8` + `text-xs`
  （实测：桌面档 32px/12px、窄屏档 36px/12px，与按钮完全一致）。
- **「昵称看起来有点歪」的根因与修法**：触发器和菜单项都是 `items-center` 的 flex 行，`text-sm` 默认行高 1.5（20px 行盒）。中文字体的 ascent/descent 常上下不对称（下沿留得多），于是「行盒居中」在视觉上会偏低 1~2px。把行高收到 `leading-tight`（1.25）后行盒紧贴字形，flex 居中 = 视觉居中。
  **不用** `leading-none`（1.0）：`g` `y` `p` 这类下伸部会被削掉，而中文昵称里拼音名/英文 ID 很常见。
- 打开状态下任意 document mousedown 或 window scroll（capture）都会关闭菜单（select.tsx:48-62）。
- 菜单入场用 `animate-scale-in`，关闭先置 `closing` 播 `animate-fade-out`、280ms 后卸载（`closeMenu`），收尾不再被切掉。
- 头像路径**必须**走 `RemoteThumb`（`cacheManager` → 后端 `download_image`）：森空岛图片 CDN 对不带 Referer 的原始 `<img>` 请求会拒绝。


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
**职责**：玻璃风格的悬浮提示（hover / 键盘聚焦触发，portal 到 `document.body` 的 `fixed` 浮层）。**替代原生 `title`**；纯文本 `title` 的全局自动替换另见 `src/components/native-tooltip-host.tsx`。
**导出**：`Tooltip`、`GlassTooltip`、`GlassTooltipProps`、`TooltipVariant`、`TooltipAnchor`、`TOOLTIP_EXIT_MS`、`anchorOf`、`TooltipPanel`
**主要依赖**：`react`（Context/useRef/useState/useLayoutEffect/useMemo）、`react-dom`（`createPortal`）、`@/lib/utils`（`cn`）、**`@/hooks/useMediaQuery`（`useSupportsHover`）**

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `GlassTooltipProps` | tooltip.tsx:15 | 继承 `HTMLAttributes<HTMLSpanElement>`；`delay?`（默认 120ms，扫过不连闪）、`variant?`（见下） |
| `TooltipVariant` / `TOOLTIP_VARIANT` | tooltip.tsx:28 / :183 | 三档材质：`glass`（`lg-regular`，数据页默认）/ `clear`（`lg-clear`，压在照片视频上、文字仍是主题色）/ `media`（`lg-media-chip`，游戏 HUD 恒白字深底）。**media 档不加 `border`**，只保留柔光带 |
| `TooltipAnchor` / `anchorOf` | tooltip.tsx:31 / :68 | `anchorOf(trigger: Element)` 量触发元素 `getBoundingClientRect()`，默认弹在上方，上方不足 96px 翻到下方；只给候选中心点，**不做夹取**。导出供全局 `NativeTooltipHost` 复用 |
| `TOOLTIP_EXIT_MS` | tooltip.tsx:80 | 退出驻留时长 `190ms`（配合 `--lg-dur-fast: 180ms`） |
| `TooltipPanel` | tooltip.tsx:192 | 门户渲染主体（导出供 `NativeTooltipHost` 共用）。`useLayoutEffect` 量出真实宽度后把中心夹在视口内（贴边图标的气泡不会被推出屏幕），再用 `translate(calc(-50% + Npx), …)` 定位；`key={seq}` 保证每次打开重放入场；`closing` 时内层面板换为退出动画类 |
| `TOOLTIP_PANEL` | tooltip.tsx:189 | 共用外观：`rounded-xl` + `px-3 py-2 text-xs leading-relaxed` + `max-w-[min(20rem,…)]` + `whitespace-normal break-words`（**允许换行**，长说明不会被拉成一条长带）；动画类按 `closing` 取 `lg-float-out-sm` 或 `lg-float-in-sm`（写在内层面板，不覆盖外壳定位 transform） |
| `useTooltipApi` | tooltip.tsx:82 | 状态机：`anchor` / `closing` / `seq` / `open` / `close`；`close()` 置 `closing=true` 并在 `TOOLTIP_EXIT_MS` 后清空 `anchor` 卸载；`open()` 取消待执行的卸载；滚动与窗口缩放触发收起 |
| `useTriggerHandlers` | tooltip.tsx:257 | 触发器共用逻辑：延迟弹出 + 离开即收（走 `close` 播退出）+ 卸载清定时器 |
| `GlassTooltip` | tooltip.tsx:287 | 触发容器 `relative inline-flex`，只响应 hover；调用方的 `onMouseEnter/onMouseLeave` 仍会被转发 |
| `GlassTooltip.Content` | tooltip.tsx:324 | `role="tooltip"`（由 `TooltipPanel` 外壳提供）。**触屏（`useSupportsHover()` 为 false）不渲染** —— 触屏没有悬停，气泡永远不显形，且它的定位层可能接住手指点击 |
| `TooltipProps` / `Tooltip` | tooltip.tsx:351 / :357 | 额外响应 `onFocusCapture`/`onBlurCapture`（键盘聚焦也弹出），其余同 `GlassTooltip` |
| `Tooltip.Content` | tooltip.tsx:402 | 与 `GlassTooltip.Content` 同实现（共用 `TooltipPanel`），差别仅在上面的触发方式 |

**备注**：
- 用法固定为「容器 + `.Content` 兄弟节点」：`<GlassTooltip><X/><GlassTooltip.Content>…</GlassTooltip.Content></GlassTooltip>`。`variant` 通过 Context 下发，写在容器上即可。
- **入场只做位移/缩放，绝不做淡入**：`lg-float-in-sm` 仅 transform；退出才用 `lg-float-out-sm` 淡出（元素本就在消失，`opacity < 1` 只在退出阶段出现）。注意位移/缩放动画必须放在内层材质面板上，不能覆盖外壳 `translate(...)` 定位。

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
**职责**：远程缩略图组件：先把 http(s) 地址经 `cacheManager`（后端 `download_image` → 本地文件 → blob URL）下载缓存再显示；**加载失败或地址为空回退为首字母占位块**，加载中显示转圈（可选文案）。**按可见性懒加载**：只有进入视口 `LOAD_ROOT_MARGIN`（400px）内才 `request` + `load`，滑出后交出引用并卸掉 `<img>`。**首帧命中缓存就直接画真图**（见 `initialSnapshot`）—— 从详情返回首页时虚拟窗口内的缩略图会重挂载，已按住的图片不会先白一帧。使用方：媒体推送卡片与详情（`components/feed/*`）、搜索结果与作者主页、`/building`、`/game-data`、下拉头像等。

**导出**：`RemoteThumb`。
**主要依赖**：`react`（useState/useEffect/useRef/useCallback）、`clsx`、`react-i18next`、`@/utils/imageCacheManager`（`cacheManager`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `LOAD_ROOT_MARGIN` | remote-thumb.tsx 约 13 | `"400px"`：进入视口外扩 400px 才开始下载，与 `utils/imageLoader.tsx` 的 `Img` 取同一量级 |
| `initialSnapshot(src)` | remote-thumb.tsx:43-49 | 首次渲染的同步快照 `{ url, decoded }`：先经 `isBundledAsset`（:39-41，`/` 开头且非 `//`）把 `public/` 内置路径原样返回（`decoded: true`）；否则要求 `cacheManager.isHeld`（被 pin 或仍被引用，即视口缓冲带内）且 `peek` 命中，才返回 URL 并置 `decoded=true`；否则返回空、走原有的「进缓冲带再加载」 |
| `RemoteThumb` | remote-thumb.tsx:108 | props：`src?`（远程地址，空则直接渲染占位）、`alt`（占位字母与 aria-label）、`className?`（尺寸/圆角，占位与图片共用）、`fallbackClassName?`（占位块追加样式）、`showLoadingText?`（加载中是否显示「正在加载…」文案）；加载 effect（:161 起）对 `/assets/...` 内置资源直接短路置 `resolvedSrc`/`decoded`/`armed`，不进入 `cacheManager` |
| `attachRoot` | remote-thumb.tsx:148 | 回调 ref：占位块与 `<img>` 两个形态共用，节点互换时把新节点重新挂到同一个 `IntersectionObserver` 上 |
| `armed` | remote-thumb.tsx:138 | 是否已进入缓冲带开始加载。⚠️ 加载态必须用它而不是 `!showImage && src`，否则视口外几百个占位块全都跑 `animate-spin` |
| `showLetter` | remote-thumb.tsx:313 | `!src \|\| failed`：首字母只给「真的没图」，未加载与加载中都不画 |

**备注**：
- **四种视觉状态**：未进入缓冲带（纯色空块，**不画首字母也不转圈**）/ 加载中（转圈，可选文案）/
  已就绪 / 失败（首字母）。早期「加载中」只是淡淡一层 `animate-pulse` 底色，慢网下一整屏都是
  跳动的空块、分不清在加载还是坏了；现在加载中画的是**转圈**，大尺寸位置（网格封面、详情主图）
  再配一行文案（`showLoadingText`），头像/图标位放不下文字只转圈。
  「首字母」只保留给**真的没图**（地址为空或下载失败）—— 巨大封面上浮一个标题首字母既没有
  信息量又像坏图，而它马上就会被真图替掉。
- ⚠️ **解码用游离的 `new Image()`，不是 `img.decode()`**：加载态下根节点是占位块、`<img>` 还没挂载，
  拿它的 ref 永远是 null —— decode 永远跑不到，结果是「一直转圈、图永远不出来」。游离 Image 解码完
  再把 blob URL 交给 React 渲染，浏览器复用已解码位图，上屏无二次开销。
- 渲染成功后的 `<img>` 带 `decoding="async"`：不阻塞主线程，帖子流滚动不发涩。
- **首帧命中缓存直接上屏（2026-12）**：`resolvedSrc`/`decoded` 的 `useState` 初值取自
  `initialSnapshot`，而不是等 `useEffect` 里问缓存 —— effect 在首次绘制**之后**才跑，
  那时占位块已经上屏。这是「从详情返回帖子流先白一帧、再一张张冒出来」的修法：
  `currentView` 页面级切换会卸载首页，返回时虚拟窗口内的缩略图组件重新创建；同步取值
  才能让已按住的图片首帧就是真图。
  `src` 变化时 effect 里的重置同样走 `initialSnapshot` 取基线（不再无条件清空），
  否则命中缓存的新 `src` 会被打回空块再补回来，白闪一下。
  ⚠️ 判据是 `isHeld`（被 pin 或仍被引用）而**不是** `isCached`：缓存里通常躺着几十张早已
  滚出视口的图，让它们一起上屏会把解码位图全留在内存里，与「滑出 400px 即卸 `<img>`」冲突。
  `isHeld` 只覆盖缓冲带内那十几张 —— 正好是返回时眼前一屏，它们由
  `media-feed.tsx` 的 `pushView` → `cacheManager.holdReferenced()` 在离开那一刻按住。
- 内存里已有该图时（`cacheManager.isCached`）在 `load()` 里直接置 `decoded=true`，不闪转圈。
- **引用计数与可见性绑定（2026-12）**：只在一张图处于视口 400px 内时 `request`，
  滑出缓冲带立刻 `release` 并把 `<img>` 换回占位块。虚拟列表会卸载离开渲染窗口的卡片，
  同时可见性观察器会在 400px 缓冲带外释放图片引用；若按「图片曾经挂载就一直持有」，
  缓存里所有曾经显示过的图都会变成受保护条目，`evictOne` 无法淘汰（见
  `imageCacheManager` 的 `isProtected`）。滚回来时 blob 若还在缓存里即刻复用，被淘汰了才重新下载。
- 与 `<Img>` 的区别——`Img` 有 IO 懒加载但失败时永远停留在 animate-pulse 占位（无法区分失败），
  本组件通过自己持有 `cacheManager.load` 的 Promise 区分加载中/失败，且额外做了「滑出即卸」。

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
| `GlassSelect` + `GlassSelectProps`、`GlassSelectOption`、`SelectAvatar` | glass/index.ts:19-22 | 来自 `../select`（`SelectAvatar` 是选项前缀头像件，见下节） |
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
| `QqIcon` | icons.tsx:80 | 腾讯 QQ 彩色企鹅矢量图标（直接取自本地 QQNT 安装包 `resource/icons/brand_qq_color_24.svg`；黑/白企鹅 + 红围巾 + 橙嘴/脚，`currentColor` 黑色部分固定为 `#111111` 以兼容深色主题），props：`size` 默认 24；设置页「交流群」一键加群按钮与二维码弹窗使用 |
| `MoonIcon`/`SunIcon`/`ComputerIcon`/`HeartIcon`/`SearchIcon`/`HomeIcon`/`ChartIcon`/`SettingsIcon`/`UsersIcon`/`ProjectsIcon`/`CalendarIcon`/`HelpIcon`/`DeveloperIcon`/`AccountIcon`/`StarIcon`/`GachaIcon`/`MedalIcon`/`BookmarkIcon`/`TagIcon`/`FolderIcon`/`BellIcon`/`MegaphoneIcon`/`PlusIcon`/`ChevronLeftIcon`/`EditIcon`/`TrashIcon` | icons.tsx:77-106 | lucide 图标（Moon/Sun/Monitor/Heart/Search/Home/BarChart3/Settings/Users/FolderOpen/Calendar/HelpCircle/Code/User/Star/Sparkles/Award/Bookmark/Tag/Folder/Bell/Megaphone/Plus/ChevronLeft/Pencil/Trash2）的 MorphIcon 封装；`MegaphoneIcon` 用于 urgent 公告弹窗 |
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
6. **层级风险**：全局提示走消息队列（标题栏弹窗），modal/AlertDialog 遮罩为 `z-[100]`，Select 菜单 `z-[9999]`，BackToTop 为 `z-[10003]`。
7. **依赖包名**：图标库为 `lucide`（v1.70.0）而非常见的 `lucide-react`；动效图标为 `morphicons`（v2.0.2，2.0 起 filled 变体真实渲染为填充）。
8. **`GlassSelect` 关闭策略**：菜单打开时任意滚动（capture 阶段）都会关闭菜单（select.tsx:42）。
9. **`Select` 静默不渲染**：未提供 `onValueChange`/`onChange` 时返回 `null`（select.tsx:148）。
10. **`confirmDialog` 依赖 Host**：未挂载 `ConfirmDialogHost` 时永远 resolve `false`（confirm-dialog.tsx:18）。

## `src/components/ui/media-pager.tsx`
**职责**：媒体翻页器 —— **图片与视频共用同一个舞台**，一次只显示一项，左右滑动/箭头/圆点切换；图片可点开进 `ImageViewer`。舞台尺寸**由父容器决定**（组件自身 `h-full w-full`），所以详情弹窗里换内容不会改变弹窗大小。翻页带**交叉淡入淡出**（连续位置模型，画面本身不平移，见备注），并且**始终首尾相接**（最后一张的下一张就是第一张）。

**导出**：`MediaPager`（props: `items: MediaItem[]` / `onOpenImage(imageIndex, originRect?)` / `alt` / `initialIndex?` / `autoPlayVideo?` / `hideChrome?` / `onVideoTap?` / `onVideoEnded?`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `SWIPE_SLOP` | media-pager.tsx:16 | 8px，判定「点击」还是「滑动」的阈值 |
| `SETTLE_MS` | media-pager.tsx:23 | 260ms，松手/跳页的淡入淡出时长（对齐 `--lg-dur-base`）。`transition` 里写的是同一个数字，**两处必须一致**（否则定时器结束时过渡还没跑完，`phase` 提前归 `none` 会把动画掐断） |
| `FLING_VX` | media-pager.tsx:25 | 0.5 px/ms，甩动判定：超过它就不再只看落点，直接按方向翻一页 |
| `ADVANCE_RATIO` | media-pager.tsx:27 | 0.2，非甩动时翻页所需的位移占舞台宽度比例 |
| `paintedImageRect` | media-pager.tsx:40 | `object-contain` 图片**真正画出来**的屏幕矩形：图片盒子是满舞台的，画面只占中间一块，按自然尺寸反算居中后的那块，供查看器展开动画取起点 |
| `PagerImage` | media-pager.tsx:88 | 单张图片，**走 `useCachedImage`**（不是裸 URL）；`h-full w-full object-contain` —— 等比放大/缩小到**正好有一边贴住舞台边缘**（横图左右贴边、竖图上下贴边、方图四边贴边），不裁内容也不留大片空白，且**不按自身比例撑高舞台**。加载中是**转圈 +「正在加载…」**（详情舞台整块黑底，只转圈会让人以为播放器挂了）。**自身不做位移也不做透明度**，两者都由外层页容器负责 |
| `PagerPoster` | media-pager.tsx:144 | 视频项的**非当前**形态：只画封面，不建播放器。翻页窗口里同时存在前后邻页，若都挂 `HlsVideo` 一次滑动会建三路 HLS |
| `MediaPager` | media-pager.tsx:276 | 根节点 `h-full w-full`（高度由父级给）；连续位置 `pos` 驱动**不透明度**；仅当前视频项渲染 `HlsVideo` |
| `hideChrome`（prop） | media-pager.tsx | `true` 时不渲染**任何**翻页控件：页码徽标、左右箭头、底部圆点行、`▶ 视频 720P` 档位角标。详情弹窗的视频帖用它（视频是主体，页码/角标只是噪音） |
| `onVideoTap`（prop） | media-pager.tsx | 透传给 `HlsVideo.onStageClick`。返回 `true` 表示点击已被消费（详情弹窗用它做「评论区开着时点视频 = 收起评论区」，且**不暂停**） |
| `onVideoEnded`（prop） | media-pager.tsx | 透传给 `HlsVideo.onEnded`（详情连播）。传了它就不循环单条视频，否则 `ended` 不触发。与「媒体翻页首尾相接」无关 |
| `useStageBackdrop`（内部调用） | media-pager.tsx 约 570 | 舞台底色（mica）：按**当前项**取图片（视频取封面，封面缺失时退回 `preferredVideoInfo().url`），交给 `hooks/useStageBackdrop` 算出 9 个 `--stage-*` 自定义属性，写到根节点 `style` 上。视频项传 `forceDark = true`（播放器画面外框本身是黑的，留边近白会在边界留一圈亮边，且浮层白字需要暗底）。**只跟 `index` 走**，不给窗口里前后页各算一份 |

**备注**：
- **翻页动画用连续位置模型 + 交叉淡入淡出**：唯一真值是 `pos`（单位是「第几项」，可以是 2.37），不是整数下标。
  每个可见项按 `d = 该项位置 - pos` 算出权重（`d` 为 0 表示正在舞台上，`|d|` 为 1 表示已经走完），
  因此拖动 = `pos` 跟手变化、松手/箭头/圆点 = 把 `pos` 动画到某整数，三种操作共用同一套动画。
  **画面本身不位移**（没有 `translate3d`），只改不透明度，所以也就不存在「从左滑出还是从右滑出」的选择。
  早先只有整数 `index` + `dragDx * 0.22` 视差，松手直接改下标 —— 画面只蹭一下就整体换掉。
- **不透明度的分配有个坑**：相邻两页的 `|d|` 加起来正好是 1，看着像各给 `1 - |d|` 就是互补交叉淡出，
  其实正中时两边都是 0.5，叠到黑底上总覆盖率只有 **0.75** —— 每次翻页画面都会先暗一下再亮回来。
  做法是把舞台当一摞纸：位于**后侧**的（`d ≤ 0`）恒为不透明垫底，**前侧**的（`d > 0`）按 `1 - d` 压在上面。
  底不透明 ⇒ 总覆盖率恒为 1，上层权重正好等于「后一页占了多少」，即按 `pos` 线性混合。
  判据必须是 `d` 的正负而**不是**「谁离得最近」：停靠时 `pos` 是一步跳到目标整数的，只有不透明度在过渡；
  若按距离选底，跳页瞬间新页恰好成了最近的一张，它的不透明度还得从 0 动画到 1，两层同时变就退回那个 0.75 的下陷。
  每页容器带不透明底色（现在是 `.lg-stage-mica`，原来是 `bg-black`）：一页得是**完整的一帧**（画面 + 留边），否则 `object-contain` 留下的留边是透明的，
  垫在底下的上一页会从黑边里透出来，比例一换就能看到。
- **图片按「一边贴边」最大化**：`object-contain` + `h-full w-full` 让受限的那一边正好顶到舞台边缘，
  另一边居中留黑。不用 `object-cover` 是因为它虽然四边都贴边，但要裁掉画面（九宫格里被裁的可能
  正是细节）。早先是 `max-h-full max-w-full` + `width/height: auto`，小图**按自然尺寸居中**，
  459×689 的图在 800px 高的舞台里只占三分之一，上下大片留白。
- **只渲染窗口内的项**（`|d| < 1.2`，最多三项）。全部渲染会把整帖原图一次全下载；窗口渲染
  顺带让「滑到下一张时它已在下载」。
- **始终首尾循环**（`loop = total > 1`，两项也循环）：每项位置取**与 `pos` 同余的最近整数**
  （`nearestCongruent`），`pos` 允许无限增减、不做取模归一，也不用在两端垫假页。
  两项时左右邻页虽是同一张图，但同一时刻只会渲染其中一个同余位置，不会同 key 渲染两次。
- 因为**永远可以循环**，箭头不再有禁用态、拖动不需要橡皮筋，`RUBBER_BAND` / `clampPos` /
  非循环夹取已删除（不循环的分支全部不可达）。
- **跨多页跳转走交叉淡出**（点圆点从第 1 张跳到第 6 张）：中间几页没渲染，
  所以用 `ghost` 叠层淡出旧画面。`ghost` 的 `z-0` **必须在底部圆点栏 `z-[1]` 之下**，
  否则它那块黑底会把页码一起盖住。
- ⚠️ 取查看器 `originRect` 时必须限定在当前页（`[data-pager-active="true"]`）内找 `<img>`：
  邻页也会渲染 `<img>`，而当前页按 `|d|` 降序排在 DOM 最后，直接 `querySelector("img")`
  拿到的是邻页的图，展开动画会从屏幕外的错误位置缩过来。**并且还要经 `paintedImageRect`**：
  图片盒子是满舞台的，直接用 `getBoundingClientRect()` 会让展开动画从一个远大于画面的范围缩进来。
- **淡入淡出进行到一半又按下**：撤掉过渡，画面一步落到终点，然后正常跟手。
  位移时代还能靠 `getComputedStyle` 反解出「画面此刻在哪」把跟手接上，透明度没有这样的反解
  （两页都在插值，`posRef` 里早就是终点值），所以直接收尾。`locked` 只表示
  「单页图集，没有下一页可翻」——单页也要接管指针，否则点不开大图。
- 纵向滑动**仍要走轴锁判定**（`SWIPE_SLOP` + `|dy| > |dx|` → 放弃手势还给页面滚动），
  否则「上下滑一下」会被记成点击而后弹出大图。
- ⚠️ **组件自己不定高**：早期它按内容比例撑开、再用 `STAGE_MAX_HEIGHT` / `IMAGE_MAX_HEIGHT` 封顶，
  结果是「竖图帖弹窗高、横图帖弹窗矮」。现在舞台由调用方给定（详情弹窗是一块固定区域），
  组件只负责把内容 `object-contain` 塞进去 —— 这是「每条内容打开后弹窗一样大」的前提。
- **舞台底色不再是纯黑**：根节点用 `.lg-stage-mica`（近黑/近白中性底 + 图片**边缘**主色的径向微弱染色，
  mica 观感），颜色由 `utils/imageTheme.ts` 从画面接壤边带采样得出，见该文件与
  `hooks/useStageBackdrop.ts` 的说明。浮层控件（页码徽标/箭头/圆点/底部压暗/加载文案）
  全部改用 `--stage-fg*` / `--stage-chip-bg` / `--stage-arrow-bg*` / `--stage-scrim-*`，
  浅色舞台下自动切成近黑前景 —— **不要再写死 `text-white` / `bg-black/45`**。
  每页容器也带 `.lg-stage-mica`（**必须不透明**，理由见下一条），但它继承根节点的变量，
  不单独取色。
- **圆点/档位信息浮在画面底部**（绝对定位 + 渐变），不占额外高度；视频项抬到 `bottom-14`，
  避开播放器自己的进度条/音量/全屏按钮。
- **为什么把视频并进来**：原先视频单独占左栏下方一块，视频帖左栏很高、图片帖很矮，
  弹窗高度随内容跳动；两项媒体同时存在时左栏被拉得更长。
- 视频项**不接管指针事件**：否则点播放条、拖进度条会被当成翻页手势。
- **视频帖不显示封面图**：`buildMediaItems` 会把与 `video.cover` 同一张的图从图集里剔除（见 `viewerImages`），点开视频帖直接落在播放器上。
- `autoPlayVideo` 打开时**同时**给 `HlsVideo` 传 `defaultMuted` —— 带声音的自动播放会被 WebView 策略拦下（`play()` reject），表现是「视频帖点开只有封面不动」。列表里绝不自动播放（多个视频会一起吵）。
- 媒体序列由 `utils/feedMedia.ts` 的 `buildMediaItems` 生成（图片在前、视频在后）；
  详情弹窗用 `buildDetailMediaItems`（**有视频就只留视频**，所以视频帖的 `MediaPager` 只有一项，
  翻页动画只对多图帖生效）。
- **不用 emoji / 字符画**：计数徽标用 `PlayIcon`，翻页用 `ChevronLeftIcon` / `ChevronRightIcon`（`components/ui/app-icon.tsx`）。
- ⚠️ **本目录下所有图片都必须经 `useCachedImage`（后端 `download_image`）**，不能把 CDN 裸 URL 直接塞进 `<img>`：部分 WebView 环境下裸 URL 加载不出来，表现为「缩略图能看、放大一片黑」「主图正常、缩略图条全是裂图」。涉及 `PagerImage`、`PagerPoster`、`ImageViewer` 主图与 `ThumbImage`、`HlsVideo` 的 `CachedPoster` / `poster`。
- **圆点/档位信息浮在画面底部**（绝对定位 + 渐变），不占额外高度；视频项抬到 `bottom-14`，
  避开播放器自己的进度条/音量/全屏按钮。
- **为什么把视频并进来**：原先视频单独占左栏下方一块，视频帖左栏很高、图片帖很矮，
  弹窗高度随内容跳动；两项媒体同时存在时左栏被拉得更长。
- 视频项**不接管指针事件**：否则点播放条、拖进度条会被当成翻页手势。
- **视频帖不显示封面图**：`buildMediaItems` 会把与 `video.cover` 同一张的图从图集里剔除（见 `viewerImages`），点开视频帖直接落在播放器上。
- `autoPlayVideo` 打开时**同时**给 `HlsVideo` 传 `defaultMuted` —— 带声音的自动播放会被 WebView 策略拦下（`play()` reject），表现是「视频帖点开只有封面不动」。列表里绝不自动播放（多个视频会一起吵）。
- 媒体序列由 `utils/feedMedia.ts` 的 `buildMediaItems` 生成（图片在前、视频在后）；
  详情弹窗用 `buildDetailMediaItems`（**有视频就只留视频**，所以视频帖的 `MediaPager` 只有一项，
  翻页动画只对多图帖生效）。
- **不用 emoji / 字符画**：计数徽标用 `PlayIcon`，翻页用 `ChevronLeftIcon` / `ChevronRightIcon`（`components/ui/app-icon.tsx`）。
- ⚠️ **本目录下所有图片都必须经 `useCachedImage`（后端 `download_image`）**，不能把 CDN 裸 URL 直接塞进 `<img>`：部分 WebView 环境下裸 URL 加载不出来，表现为「缩略图能看、放大一片黑」「主图正常、缩略图条全是裂图」。涉及 `PagerImage`、`PagerPoster`、`ImageViewer` 主图与 `ThumbImage`、`HlsVideo` 的 `CachedPoster` / `poster`。

## `src/components/feed/hover-video-preview.tsx`
**职责**：网格里**视频帖的悬停预览**：静音、循环、无控件。与详情里的 `HlsVideo`（完整播放器）刻意分开。
**导出**：`HoverVideoPreview`（props: `src` / `poster` / `active` / `className?`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `HOVER_DELAY_MS` | hover-video-preview.tsx:36 | 悬停 **260ms** 后才真正加载。不防抖的话「从卡片 A 划到 B」会把中间每张都创建+销毁一次 hls 实例 |
| `HoverVideoPreview` | :54 | `active` 为假 → **连 `<video>` 都不创建**；离开立即 `hls.destroy()` 并摘 `src` |

**备注**：
- 与 `HlsVideo` 的分工：用户**还没决定要看**时给静音循环预览（无控件、无进度），点开详情才是完整播放器。
- **懒加载 + 立即销毁**：瀑布流一屏十几张卡片，绝不能同时挂十几路 HLS。已验证「划过 6 张 → 创建 0 个；停在 1 张 → 存活 1 个」。
- ⚠️ **封面只在真的出画面后才淡入**：反过来（hover 就把封面淡掉）会在防抖 260ms + 起播缓冲期间露出一块底色，正是「鼠标一放上去卡片先白了」的观感来源。
- 失败（`auth_key` 过期 / 编解码不支持）**静默回退封面**，不弹错误 —— 用户本来就没主动要播放。
- 页面隐藏时 `pause()`，回到前台且仍悬停才恢复：后台不该继续解码视频。
- 地址与 hls 参数来自 `utils/videoProxy.ts`（与详情播放器共用，避免「详情能播、预览黑屏」）。

## `src/components/feed/feed-card.tsx`
**职责**：Feed 帖子卡片。默认 `layout="grid"` 用于发现/搜索等紧凑网格；首页使用 `layout="stream"`，按官方网页的纵向顺序展示作者/时间、最多 4 张图集缩略图、标题与互动。
**导出**：`FeedCard`（props: `entry` / `layout?` / `onOpen` / `gameLabel` / `onToggleLike` / `onToggleCollect` / `busy` / `attitudeOptions?` / `onOpenAuthor?`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `MEDIA_BADGE_CLASS` | feed-card.tsx:82 | 封面角标（视频/多图）。**刻意不用玻璃**：首页虚拟 stream 卡本身已有一层 `.lg-material` 真毛玻璃，角标若带 `backdrop-filter` 会造成嵌套模糊；未虚拟化的 grid 卡用 `.lg-material-flat`，徽标也不额外建层。网格与首页都统一用 `bg-black/55` 纯色角标 |
| `ActionButton` | feed-card.tsx:91 | 列表内的点赞/收藏按钮：`aria-pressed` 表达选中态，`stopPropagation` 防止触发「打开详情」；`size="md"` 在窄屏下加 `narrow:min-h-10` 提升触控热区 |
| `FeedCard` | feed-card.tsx:165 | 根元素是可键盘打开的卡片，因为内含点赞/收藏两个真按钮。只有 `viewKind=2` 才把 `imageList` 当作图片图集；`viewKind=3` 即使列表项带正文图片元数据，也不渲染成卡片封面。首页 `stream` 用独立的 `.lg-material` 真毛玻璃，虚拟化 `overscan=1` 限制层数，**禁止改回 `.lg-material-flat`**；发现/搜索等未虚拟化 `grid` 用 `.lg-material-flat`。窄屏 stream 卡收紧留白（`narrow:px-3.5` 等），互动行隐藏第 3 个及以后的话题 chip（`narrow:[&>span:nth-of-type(n+3)]:hidden`）保证标签与点赞/收藏同排不折行挤压。卡片根带 **`data-feed-card`**、媒体区域带 **`data-feed-cover`**，供共享元素打开动画使用 |

**备注**：
- 封面比例来自 `utils/feedMedia.ts` 的 `coverAspect()`（原图 `width/height` 夹紧到 0.6~1.25），
  不再硬编码 `aspect-[4/5]` —— 等高网格看起来像表格，官方是参差的。
- 缩略图走 `RemoteThumb`（下载缓存 + 失败回退首字母），`absolute inset-0 h-full w-full` 铺满比例框。
- **视频帖悬停预览**：`onMouseEnter/Leave`（不是 `mouseover/out` —— 后者在卡片内部子元素间移动也会触发）
  挂 `HoverVideoPreview`，只有 `supportsHover()` 为真（鼠标/触控板）且 `viewKind===1` 时才挂监听；
  触屏没有 hover，挂了只会在点按时闪一下。预览层的 z 序在封面之上、「视频」角标之下 ——
  角标要在预览期间继续可见，否则用户会忘记这是视频。


## `src/hooks/useMasonryColumns.ts`
**职责**：把一维列表按「**最矮列优先**」切成 N 列，得到错落瀑布流。
**导出**：`useMasonryColumns<T extends MasonryItem>(items, columns): T[][]`、`MasonryItem`（`{key, aspect}`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `CARD_FOOTER_HEIGHT` | useMasonryColumns.ts:20 | 卡片文字区估算高度（96px），只用于挑列 |
| `REFERENCE_COLUMN_WIDTH` | :29 | 估算基准列宽（280px）。刻意不读真实容器宽度：所有列同宽，它只是权重，固定值让同样输入永远得到同样分列 |
| `useMasonryColumns` | :44 | `useMemo` 内逐项找最矮列推入；并列取下标小的，保证结果稳定 |

**备注**：
- ⚠️ **不要换回 CSS `columns`**：那是「填满一列再换下一列」，翻页追加会整列重排 —
  卡片会在用户眼皮底下跳位置，而且视觉顺序与 Tab 顺序相反。
  本 hook 是**增量**的：第 N+1 项只追加到某一列末尾，前面已排好的位置不变。
- 高度是估算（封面 `列宽 / aspect` + 文字区定高），只影响「分到哪一列」，不影响卡片实际尺寸。
- 调用方必须让 **JS 分列列数与 CSS 栅格列数来自同一个值**（`media-feed.tsx` 用 `matchMedia`
  算出 `layoutColumns` 再映射成静态 `grid-cols-*`）—— 只改一边会少掉整列内容。

## `src/utils/feedMedia.ts`
**职责**：把图集与视频合并成统一的 `MediaItem[]` 序列，供 `MediaPager` 消费；并提供图片/视频的展示档位与尺寸解析。

| 符号 | 说明 |
| --- | --- |
| `MediaItem` | 联合类型：`{kind:"image",image,imageIndex}` \| `{kind:"video",video}` |
| `isFeedImagePost(item)` | 只有 `viewKind=2` 是图片图集帖；`viewKind=3` 的正文图片不作为媒体图集 |
| `viewerImages(images, videos)` | **查看器序列**：剔除被当成视频封面的那张图（剔完为空则回退原数组） |
| `buildMediaItems(images, videos)` | 图片在前、视频在后；图片项的 `imageIndex` 等于它在 `viewerImages` 里的下标 |
| `preferredImageUrl(image)` | 弹窗内展示档位：`fullScreen` → `fullScreenLandscape` → `halfScreen` → 原图 |
| `imageSize(image)` / `videoSize(video)` | 字符串宽高 → 数字（解析失败按 0），用于给舞台预留 `aspect-ratio` |
| `preferredVideoInfo(video)` | 优先 720P，其次第一档 |
| `mediaThumbnail(item)` | 图片取自身 URL，视频取 `cover` |
| `coverAspect(item)` | **卡片封面宽高比**：`cover` → `imageList[0]` → `videoList[0].cover`，再夹紧到 `0.6 ~ 1.25`。错落瀑布流靠它决定每格占多高 |
| `DEFAULT_COVER_ASPECT` | 拿不到尺寸时的兜底（`0.8` = 4:5，与旧的等高网格观感一致） |
| `buildDetailMediaItems(images, videos)` | **详情媒体序列**：调用方只给 `viewKind=2` 传图集；文字帖的 `document` 图片由正文按块顺序显示，不占媒体舞台。有视频时**只保留视频**（摘掉配图） |

> ⚠️ `imageIndex` **不能用 `imageList` 的原始下标**：视频封面被剔除后两者会错位，表现为「点第二张，放大的是第一张」。查看器与翻页器必须都取 `viewerImages` 的同一份结果。
>
> ⚠️ `coverAspect` 的**夹紧**不是可选的：服务端尺寸从 459×689 到 4000×6000 都有，还有整张长截图
> 这类极端比例。不夹的话超长图会把一列撑到几屏高、超宽图会缩成几像素的细缝。

## `src/components/ui/image-viewer.tsx`
**职责**：全屏图片查看器 —— 缩放（1x~8x）、拖拽平移、旋转（90° 步进）、多图翻页、**点空白关闭**；**拖拽只平移，不改缩放**。

**导出**：`ImageViewer`（props: `images` / `index: number \| null` / `onIndexChange` / `onClose` / `alt`）、`ImageViewerImage`（接口）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `MIN_SCALE` / `MAX_SCALE` | image-viewer.tsx:20-21 | `1` / `8` |
| `ZOOM_STEP` | image-viewer.tsx:23 | `1.25`，滚轮/按钮/捏合的单档倍率 |
| `DOUBLE_CLICK_SCALE` | image-viewer.tsx:25 | `2.5`，双击放大目标 |
| `ROTATE_STEP` | image-viewer.tsx:27 | `90`，每档旋转角度 |
| `CLICK_SLOP` / `SNAP_MS` | image-viewer.tsx:29-31 | `4`px 判定「点击 vs 拖拽」的位移阈值 / `180`ms 边界吸附动画时长 |
| `ThumbImage` | image-viewer.tsx:815 | 底部缩略图（走 `useCachedImage`，避免一排裂图） |
| `clampOffset` | image-viewer.tsx:301 | **边界夹紧**：按「图片 contain 后的实际显示尺寸 × scale」，旋转 90/270 时宽高互换；`scale<=1` 直接归零 |
| `applyScale` | image-viewer.tsx:267 | 夹到 [1,8]；缩回 1x 时位移归零 |
| `zoomBy` | image-viewer.tsx:335 | 相对倍率缩放，并按新 scale 重新夹紧位移 |
| `dragRef` | image-viewer.tsx:120 | `{ active, startX/Y, baseX/Y, moved, pointerId, onImage }`。⚠️ `moved` 表示「指针离开按下点超过 `CLICK_SLOP`」，**不是**「图片真的被平移」——1x 时 `canPan` 为 false，但拖过照样算拖拽；`onImage` 记录按下点是否是 `<img>` 本体 |
| `suppressClickRef` | image-viewer.tsx:142 | 「吞掉拖拽松手后浏览器补发的那一次 click」；由 `endDrag` / `abortDrag` 置位，**下一次手势的 `pointerdown`（根层 capture）复位** —— 不用定时器，免得多一次计时器清理 |
| `handleBlankClick` | image-viewer.tsx:381 | 点空白处关闭：根层 / 顶栏 / 舞台 / 居中层**各自**判 `target === currentTarget`；`suppressClickRef` 为真时直接返回（**不消费**标记 —— 同一发 click 会依次路过三个处理器，各层必须得到同一结论） |
| `endDrag` | image-viewer.tsx:455 | 松手收尾。`moved === false` **且 `onImage`** 才切缩放（放大→还原 / 还原→`2.5x`）——按空白不算点图片，直接留给关闭；`moved === true` 时**只吸附不改缩放**，并置 `suppressClickRef`。额外用松手坐标复查一次位移，兜住「WebView 甩动时省掉 pointermove」导致 `moved` 漏判 |
| `abortDrag` | image-viewer.tsx:498 | 手势被打断（`pointercancel`、双指捏合接管、滚轮缩放）时只复位拖拽状态 + 置 `suppressClickRef`，**绝不碰缩放** |
| `originRect`（prop） | image-viewer.tsx | 被点击那张大图的屏幕矩形，供入场 FLIP 动画用；`null` 时退化成默认的轻微放大 |
| `activeOrigin` / `computedOriginRef` | image-viewer.tsx | 本次入场实际使用的起点矩形 / 上一次**算过**的起点（按引用比较）。点底部缩略图条会换一个新 `DOMRect`，从而重播动画；普通左右翻页起点不变，**不重播**（否则每翻一张都闪） |
| `entryFrom` | image-viewer.tsx | 算出来的 `{x, y, scale}`，写进 `--viewer-from-x/y/scale` |
| `stageBackdrop` | image-viewer.tsx:289 | 查看器底色的 `--stage-*` 变量（`useStageBackdrop(image?.url, stageRef)`）。根层原本是 `bg-black/95`，现改为 `.lg-stage-mica`（近黑/近白 + 图片边缘主题色）。**不传 `forceDark`**：浅色主题下留白更像相框。顶栏/工具栏/加载文案/左右箭头/底部缩略图全部改读 `--stage-fg*` / `--stage-arrow-bg*` / `--stage-dot-off` |

**交互**：
- 滚轮 / 双击 / 按钮 / 双指捏合 → 缩放；放大后可拖拽平移（`cursor: grab/grabbing`）
- `←` `→` 翻页、`+` `-` 缩放、`R` 旋转、`0` 复位、`Esc` 关闭
- 顶栏显示 `当前/总数` 与 `缩放% / 角度`；底部缩略图条可直达
- **原地点击图片**才切换放大 / 还原；**拖拽之后保持当前缩放与位置**（只做边界吸附），松手不会缩回 1x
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
- ⚠️ **拖拽松手后浏览器补发的 click 必须吞掉**：指针按下与抬起落在同一元素上时，浏览器**总会**补发一个 click，哪怕中间拖了很远；舞台做过 `setPointerCapture`，这个 click 的 target 就是舞台本身，正好满足 `target === currentTarget` —— 于是「拖完照片一松手，放大视图整个被关掉」。用 `suppressClickRef` 拦掉；它**刻意不在 `handleBlankClick` 里消费**（同一发 click 会依次路过居中层/舞台/根层三个处理器，各层必须看到同一结论），复位交给下一次手势的 `pointerdown`（根层 capture 监听）。
- ⚠️ **`moved` 只判「指针挪过 `CLICK_SLOP`」，与 `canPan` 无关**：1x 时没有可平移余量，但轻轻一划仍属拖拽而非点击；若把置位写在 `if (!canPan) return` 之后，1x 下将永远无法用「原地点击」放大。反之，若用 `canPan && moved` 去吞 click，1x 下拖一下就会误关窗。
- **不同尺寸的图片**：`max-h-full max-w-full object-contain` + `width/height: auto` —— 小图按自然尺寸居中（不放大、不糊），大图等比缩到视口内（不裁切）；`clampOffset` 里同样按 `min(…, 1)` 不放大，小图的平移边界才正确。
- 打开时锁 `body` 滚动（查看器全屏，背后不应还能滚）。
- **拖拽中 `transition: none`**：否则位移滞后手指、感觉发黏。缩放/吸附才用过渡。
- 关闭或切图时重置缩放/旋转/位移，避免下次打开还是歪的。
- 双指捏合走 `touch` 事件而非 pointer events（多指时后者语义弱）。
- **图标一律 morphicons**（`ZoomInIcon`/`ZoomOutIcon`/`RotateIcon`/`RotateBackIcon`/`ResetIcon`/`CloseIcon`/`ChevronLeftIcon`/`ChevronRightIcon`，见 `app-icon.tsx`），不用 `−` `+` `↺` `↻` `⤢` `✕` 这类字符画。

## `src/components/ui/hls-video.tsx`
**职责**：HLS（`.m3u8`）播放器封装，**自带一套自绘控件**（不使用浏览器原生 `controls`）。森空岛视频是 HLS + 带过期 `auth_key` 的签名地址；桌面 Tauri 用的是 WebView2、移动端是 Android WebView，**都不保证**原生支持 HLS，因此统一走 `hls.js`。

**导出**：`HlsVideo`（props: `src` / `poster` / `className` / `autoPlay` / `defaultMuted` / `loop`）、`CachedPoster`（文件内 `ControlButton`、`formatTime`）。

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
- ⚠️ **`defaultMuted` 必须用 ref 写 DOM property**：React 的 `muted` JSX 属性设置的是 property 而不是
  attribute，元素插入时自动播放策略已经判完了 —— 带声音的 `play()` 照样被拦。`defaultMuted` 在挂载与
  换 `src` 时显式 `video.muted = …`，是「详情弹窗打开即播」能真正播起来的原因（Android WebView 尤其严格）。
- hls.js 在 `vite.config.ts` 里单独拆成 `vendor-hls` 块（578 kB），只在打开媒体推送页时才加载。

## `src/components/ui/image-download-button.tsx`

Feed 图片的「快速保存」透明底纯图标按钮（`ImageDownloadButton`）。props：`url`（原图地址）、`className`、`size`（默认 16）、`label`。点击时 `preventDefault` + `stopPropagation`，调用 `downloadImageToFolder(url)`（`src/utils/imageDownloadService.ts`）；图标在 下载中（`LoadingIcon` 旋转）→ 成功（`CheckIcon`，1.6s 后复原）之间切换；成功经 `addMessage` 发应用消息通知（`type: "info"`，title `media_feed_page.download_saved_title`，body 为保存路径（同名去重跳过时 title 改用 `media_feed_page.download_dedup_title`，body 为已有文件路径），附 `media_feed_page.download_open_folder` 动作，内联 `onClick` 调 `revealItemInDir` 在资源管理器中定位该图片），失败经 `pushGlobalAlert` 提示原因。样式为 `bg-transparent` + 白色图标 + `drop-shadow`，不铺任何底色。

使用位置：`feed-detail-view.tsx` 舞台当前图片右下角（经 `MediaPager.onActiveImageChange` 获知当前图片）、`feed-rich-text.tsx` 正文插图右上角、`feed-comment-images.tsx` 评论图片右上角、`image-viewer.tsx` 顶栏工具栏（此处经 `className` 覆盖为 `ToolButton` 同款 `--stage-arrow-bg` 圆角底色）。

## `media-pager.tsx` 新增 prop：`onActiveImageChange`

`(image: FeedImage | null) => void`。当前舞台项为图片时回传该图，为视频 / 空时回传 `null`；由 `useEffect([current])` 触发，父级用 `useRef` 保存最新回调。详情页据此在 `MediaPager` 外层放置下载浮层按钮。

