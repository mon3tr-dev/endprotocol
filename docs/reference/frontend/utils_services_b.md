# 前端服务与工具（B 组：更新/解析/图片/日志）— 文件功能参考

> 逐文件精读源码生成。行号基于当前工作区版本，仅用于快速定位。

## `src/utils/updateService.ts`
**职责**：应用内更新服务。桌面端封装 Tauri updater 与 GitHub/镜像版本检查及验签安装；Android 支持**两种更新源**——GitHub 源走 GitHub API 列 Release，镜像源直接读 `https://updates.msk-network.cn/<channel>/latest.json` 的 `android` 字段，两者都按本机 ABI 挑选对应的拆分 APK，下载后交给系统安装器由用户确认；iOS 不支持更新。服务也负责更新日志缓存、订阅状态与消息中心通知。

**导出**：类型 `UpdateChannel`、`UpdateSource`、`UpdateStatus`、`ChangelogStatus`、`UpdateErrorCode`、`UpdateInfo`、`ManualUpdate`、`AndroidUpdate`、`UpdateCheckResult`、`RemoteVersionState`；函数 `getChannel`、`getSource`、`setChannel`、`initializeChannel`、`setSource`、`checkForUpdate`、`getCurrentUpdate`、`getCurrentUpdateInfo`、`getStatus`、`getIsDownloading`、`getDownloadProgress`、`getDownloadTotal`、`downloadUpdate`、`cancelDownload`、`hasPendingAndroidApk`、`retryAndroidInstall`、`openUpdateDialog`、`subscribeUpdateState`、`subscribeDownloadProgress`、`getRemoteVersion`、`subscribeRemoteVersion`、`fetchRemoteVersion`、`addUpdateMessage`、`checkAndNotify`、`addProgressMessage`、`updateProgressMessage`、`removeProgressMessage`。

**主要依赖**：`@tauri-apps/plugin-updater`（桌面 `check`/`Update`）、`@tauri-apps/api/core`（`invoke`）、`@tauri-apps/api/event`（`listen`）、`@tauri-apps/api/app`（动态 `getVersion`）、`@tauri-apps/plugin-process`（动态 `relaunch`）、`./platform`、`@/i18n`、`./messageStore`、`@/components/ui/global-alert`、`./configService`、`./logger`、Android 本地 APK installer 插件（`plugin:apk-installer|install_apk`）。

### 导出符号表

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `UpdateChannel` | updateService.ts:14 | 类型：`"stable" \| "preview"` 更新频道 |
| `UpdateSource` | updateService.ts:16 | 类型：`"github" \| "mirror"` 下载/检查来源 |
| `UpdateStatus` | updateService.ts:18 | 类型：`idle/checking/available/not-available/error` |
| `ChangelogStatus` | updateService.ts:25 | 类型：`idle/loading/success/failed/unavailable` |
| `UpdateErrorCode` | updateService.ts:32 | 类型：`UPDATE_CHECK_FAILED` / `CHANGELOG_FETCH_FAILED` / `DOWNLOAD_FAILED` / `INSTALL_FAILED`（后三者在本文件中未被赋值） |
| `UpdateInfo` | updateService.ts:39 | 接口：`currentVersion/newVersion/date?/body?/apkUrl?` |
| `ManualUpdate` | updateService.ts:47 | 桌面预览/频道切换候选 |
| `AndroidUpdate` | updateService.ts:54 | Android Release 更新，继承版本信息并携带 APK URL |
| `UpdateCheckResult` | updateService.ts:58 | 接口：检查结果（`available/update/changelog/changelogStatus/status/errorCode?/errorMessage?`） |
| `resolveAndroidAbi` | updateService.ts:380 | 经 `get_android_abi` 取本机 ABI（`arm64-v8a`/`x86_64`/…），结果缓存在 `androidAbi`；失败时返回 null，选择逻辑退回「只有一个 APK 就用它」 |
| `ANDROID_APK_ARCHES` | updateService.ts:392 | 资产名里的 arch 片段 → Android ABI 映射（`arm64`→`arm64-v8a`、`arm64v8a` 等），用于把 `endprotocol-android-<arch>-release.apk` 对应到本机 |
| `androidApkArch` | updateService.ts:402 | 从资产名提取 arch 片段（`endprotocol-android-<arch>-release.apk` → `<arch>`），非拆分包返回 null |
| `selectAndroidApkName` | updateService.ts:416 | 按 ABI 选资产名：有拆分包时**必须**命中本机 ABI，否则返回 null（装错架构的包会安装失败）；只有全是 universal 的旧版本才放行 universal |
| `getAndroidApkAsset` | updateService.ts:438 | 按本机 ABI 选资产（正则锚定文件名末尾，避免 `x86` 命中 `x86_64`）；没有匹配时回退 universal / 单个 APK，兼容 `v0.1.7-pre3` 及更早版本 |
| `mirrorAndroidApkUrl` | updateService.ts:481 | 更新源为 mirror 时把 `github.com/…/releases/download/<tag>/<asset>` 改写成 `<MIRROR_BASE>/<channel>/<tag>/<asset>`；非本仓库 release 资产原样返回 |
| `pickAndroidManifestEntry` | updateService.ts:520 | 从镜像清单的 `android` 字段按 ABI 取 `apks[abi].url`，取不到时回退顶层 `url`（旧清单只有顶层字段） |
| `resolveAndroidReleaseFromMirror` | updateService.ts:553 | 只读镜像 `<channel>/latest.json`（不访问 GitHub API），比较版本后按 ABI 取 APK；清单无 `android` 字段或失败时返回 null，调用方回退 GitHub |
| `resolveAndroidRelease` | updateService.ts:607 | Android 更新解析总入口：mirror 源先走镜像，失败/无条目时回退 GitHub API 路径；**先剔除没有本机 ABI APK 的 Release**（v0.1.6 及更早版本发布于 Android 流水线之前），否则会选中一个无 APK 的最新版本并误报「已是最新」 |
| `getChannel` | updateService.ts:1040 | 同步返回当前 `currentChannel`，无 IPC |
| `getSource` | updateService.ts:1044 | 同步返回当前 `currentSource`，无 IPC |
| `setChannel` | updateService.ts:1048 | 持久化频道、清空缓存与状态，再检查更新并刷新消息中心 |
| `initializeChannel` | updateService.ts:1109 | 启动时恢复频道与更新源配置，非法值回退默认（stable/github） |
| `setSource` | updateService.ts:1127 | 持久化更新源、清缓存，再检查更新并刷新消息 |
| `checkForUpdate` | updateService.ts:1177 | Android 按所选更新源检查拆分 APK；iOS 返回不支持；桌面检查验签更新。统一写入状态并广播 |
| `getCurrentUpdate` | updateService.ts:1199 | 返回缓存的 `Update`、`ManualUpdate` 或 `AndroidUpdate` |
| `getCurrentUpdateInfo` | updateService.ts:1203 | 返回最近一次的 `UpdateInfo` |
| `getStatus` | updateService.ts:1207 | 返回 `UpdateStatus` |
| `getIsDownloading` | updateService.ts:1211 | 返回下载中标记 |
| `getDownloadProgress` | updateService.ts:1215 | 返回已下载字节数 |
| `getDownloadTotal` | updateService.ts:1219 | 返回总字节数 |
| `downloadUpdate` | updateService.ts:1265 | Android 调用 `download_android_apk` 后调用 APK installer，交由系统界面由用户确认；返回 `permissionRequired` 时保留已下载 APK 并提示授权。桌面按原 Tauri updater 流程安装。**进度上报到后台任务中心**（`taskStore`，`kind: "app-update"`），异常发出 danger 提醒 |
| `cancelDownload` | updateService.ts:1415 | 中止当前下载、调用 `cancel_download` 停止后端下载，复位进度并收尾更新任务 |
| `hasPendingAndroidApk` | updateService.ts:1433 | Android 且上一次尝试已下载 APK 时为 true（供对话框切换成「重新安装」） |
| `retryAndroidInstall` | updateService.ts:1444 | 用缓存的 `lastAndroidApkPath` 重新调用 `plugin:apk-installer|install_apk`，免去重新下载整个 APK |
| `openUpdateDialog` | updateService.ts:1468 | 派发 `window` 自定义事件 `openUpdateDialog`（由全局宿主 `UpdateDialogHost` 监听） |
| `UPDATE_NOW_ACTION_ID`（export） | updateService.ts:1473 | 更新通知动作 id 常量 `"app-update:open-dialog"` |
| 动作注册 | updateService.ts:1477 | 模块加载时 `registerMessageAction(UPDATE_NOW_ACTION_ID, openUpdateDialog)`——消息可能来自会话恢复，此时内联 `onClick` 已被 `JSON.stringify` 丢弃，只剩这个 id |
| `subscribeUpdateState` | updateService.ts:1481 | 注册状态监听，返回退订函数 |
| `subscribeDownloadProgress` | updateService.ts:1488 | 与 `subscribeUpdateState` 共用监听器 |
| `RemoteVersionState` | updateService.ts:1496 | 遗留接口：远程版本状态（`version/date/body/checked/loading/error/hasUpdate`） |
| `getRemoteVersion` | updateService.ts:1523 | 返回模块内 `remoteState` 快照 |
| `subscribeRemoteVersion` | updateService.ts:1527 | 注册 `remoteListeners`，返回退订函数 |
| `fetchRemoteVersion` | updateService.ts:1534 | 防重入拉取：`checkForUpdate()` 后写入 `remoteState` 并广播；失败置 `error=true` |
| `addUpdateMessage` | updateService.ts:1572 | 向 messageStore 添加**更新通知**（「有新版本」这种可回看消息，不是进度），动作用可序列化的 `actionId: UPDATE_NOW_ACTION_ID`（并附内联 `onClick`），派发 `openUpdateDialog` 事件打开全局更新弹窗 |
| `checkAndNotify` | updateService.ts:1599 | `initializeChannel()` + `checkForUpdate()`，有更新则 `addUpdateMessage` |
| `updateTaskId` / `ensureUpdateTask` | updateService.ts:1619 / 1622 | 更新下载在后台任务中心里的那一条任务（`kind: "app-update"`，带取消回调）；**取代**了已删除的 `addProgressMessage` |
| `progressUpdateTask` / `finishUpdateTask` | updateService.ts:1635 / 1643 | 推进 / 收尾该任务（按字节上报，速度与 ETA 由 `taskStore` 统一计算） |

> **2026-11 变更**：`addProgressMessage` / `updateProgressMessage` / `removeProgressMessage` 三个导出**已删除**。它们把更新下载进度写成一条 `messageStore` 消息，导致消息中心常驻一条会一直变、不能关的「下载中 37%」。现在统一走 `@/utils/taskStore` + 标题栏的 `BackgroundTasksButton`。

### 内部结构（行号区间）

| 区间 | 内容 |
| --- | --- |
| 15–86 | 类型定义与内部接口（`GitHubRelease`、`ChangelogCacheEntry`） |
| 87–114 | 常量（仓库/镜像基址/TTL）与模块级状态变量 |
| 115–185 | SemVer 解析/比较与版本频道辅助函数 |
| 186–229 | GitHub Release 列表与预览 release endpoint 解析（`getLatestPreviewEndpoint`） |
| 230–278 | `fetchReleaseManifest`（取 `latest.json`，失败或无 `version` 返回 null）、changelog 缓存、频道切换判定与镜像 changelog URL |
| 279–728 | 更新解析：Android ABI 解析与 APK 选择（`selectAndroidApkName`）、镜像清单解析、GitHub Release 路径，以及桌面 Tauri updater |
| 731–936 | 桌面预览频道解析：`UpdateCandidate`、`resolvePreviewRelease`（同时取 stable 与 preview 清单，取更高的那个）、`resolveChannelSwitchRelease` |
| 942–1071 | 桌面/预览 changelog 获取与 `performUpdateCheck` 结果组装 |
| 1077–1471 | 公共 API：频道/来源设置、检查、跨平台下载安装/取消、对话框事件 |
| 1477–1571 | 订阅系统与遗留 `remoteState` API |
| 1573–1635 | 消息中心集成（更新提示与下载进度消息） |

**备注**：
- **Tauri invoke 命令**：Android 使用 `get_android_abi`（取本机 ABI）与 `download_android_apk`（下载缓存 APK，支持 GitHub 与镜像两种来源），并调用 `plugin:apk-installer|install_apk` 打开系统安装器；桌面继续使用 `fetch_url`、`check_update_endpoint`、`install_update_endpoint`；另经 `configService` 使用 `get_config`/`set_config`。
- **事件监听**：`listen("download-progress", …)`（:1259）；自定义 window 事件 `openUpdateDialog`、`remoteVersionChanged`。
- **网络端点**：Android 在 mirror 源下只访问 `<MIRROR_BASE>/<channel>/latest.json` 与其 APK；github 源下访问 GitHub API Release 列表与 release APK 下载。桌面使用镜像稳定/预览清单、`latest.json` 与 release changelog。
- **缓存**：changelog 为模块内 `Map`，key = `changelog_cache_{channel}_{version}`，TTL 30000ms。
- **日志写入**：全部经 `./logger` 默认实例，模块标签传在第二个实参位置（见异常项）。
- **预览频道候选比较**：`resolvePreviewRelease` **并行**拉取 stable 与 preview 两份 `latest.json`，各自与本地版本比较后收集成候选，再按 SemVer 排序取最高者。稳定版只有在**确实高于**预览版时才会胜出（例如 `0.1.7-pre2` 用户遇到 `0.1.6` 时不会降级、`0.1.3-pre1` 用户遇到 `0.1.3` 时会拿到正式版）。旧实现「stable 比本地新就立即返回」会让镜像上的 `0.1.6` 永远压住 `0.1.7-pre6`，本地 `0.1.0` 的测试版用户因此一直被告知更新到 `0.1.6`。
- **平台限定**：桌面预览频道的可下载性由后端 `check_update_endpoint` 判定（按 `platforms[<target>]` 有无条目），前端不再硬编码 `windows-x86_64`。

## `src/utils/wikiTableParser.ts`
**职责**：解析 Wiki（文档树 `blockMap`/`rowIds`/`columnIds`/`cellMap`）数据的解析器（共 743 行）。按角色/技能名定位内容文档，把文本、内联富文本段、参数表、升级材料表转换为渲染用的 `WikiRenderedBlock[]`。

**导出**：类型/接口 `InlineSegment`、`WikiSkillParam`、`WikiTextBlock`、`WikiMaterialEntry`、`WikiRenderedBlock`；常量 `WIKI_COLOR_MAP`；函数 `extractCell`、`findContentIds`、`extractMaterialsFromDoc`、`getUpgradeMaterials`、`renderWikiBlocksFromIds`、`getWikiRenderedBlocks`。

**主要依赖**：`@/types/charDetail` 的 `WikiDocumentBlock`（无任何网络/IPC 调用，纯同步数据处理）。

### 导出符号表

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `InlineSegment` | wikiTableParser.ts:3 | 内联片段：`text/bold?/underline?/color?/isDefaultColor?` |
| `WikiSkillParam` | wikiTableParser.ts:11 | 表格参数行：`label/value/nextValue?/highlighted` |
| `WikiTextBlock` | wikiTableParser.ts:18 | 文本块：`kind: "heading3" \| "text"` + `segments` |
| `WikiMaterialEntry` | wikiTableParser.ts:23 | 材料项：`itemId/count/name?` |
| `WikiRenderedBlock` | wikiTableParser.ts:29 | 联合类型：`{kind:"text"}` / `{kind:"params"}` / `{kind:"materials"}` |
| `WIKI_COLOR_MAP` | wikiTableParser.ts:80 | 22 项语义色名（`light_text_*`/`light_function_*`/`light_rank_*`）→ 十六进制色值映射表 |
| `extractCell` | wikiTableParser.ts:126 | 输入 `cell`（含 `childIds`）与 `blockMap`；遍历各 block 的 `inlineElements`，拼接 `kind==="text"/"link"` 的文本与 `kind==="entry"` 的 `count`，检测 `color==="light_text_primary"` 得 `highlighted`，收集 `entry.id/count`；返回 `{text, highlighted, entries}` 或 `null`。纯内存运算 |
| `findContentIds` | wikiTableParser.ts:363 | 输入 `widgetCommonMap`、`documentMap`、`itemName`，返回 `{contentIds[], descriptionIds[]}`。阶段一：匹配 `tab.intro.name`（经 `normalizeName` 归一化，含全角→半角、希腊字母→拉丁、µ/μ→u），命中即返回；阶段二：扫描各 `tab.content` 文档标题（`heading3`）是否包含名称 |
| `extractMaterialsFromDoc` | wikiTableParser.ts:523 | 输入文档与 `colIdx`，定位含“升级材料”标题后的首张表，取 `rowIds[1]` 数据行与 `columnIds[colIdx]` 单元格，返回 `WikiMaterialEntry[]` |
| `getUpgradeMaterials` | wikiTableParser.ts:579 | 输入 `wikiItemDetail/itemName/skillLevel/itemType/_talentRank/toMax?/filterContentId?`，返回 `WikiMaterialEntry[]`。从 `wikiItemDetail.document`（或 `.data.item.document`/`.item.document`）取 `documentMap`+`widgetCommonMap` → `findContentIds` → 按 `LEVEL_TO_COLUMN_INDEX[skillLevel]` 取列；`toMax && itemType==="skill"` 时按 12 级上限逐级累加聚合（Map 按 `itemId` 求和） |
| `renderWikiBlocksFromIds` | wikiTableParser.ts:652 | 与 `getWikiRenderedBlocks` 相同的渲染逻辑，但直接接收已确定的 `contentIds/descriptionIds`（用于同名多形态技能），返回 `WikiRenderedBlock[]`；无网络调用 |
| `getWikiRenderedBlocks` | wikiTableParser.ts:692 | 主入口：`wikiItemDetail + itemName + skillLevel + itemType + talentRank?` → `findContentIds` → 先渲染描述文档（`colIdx=-1` 只取文本，仅 `itemType==="skill"`），再按等级列渲染内容文档 → `WikiRenderedBlock[]` |

### 输入/输出样例

- **输入（文档结构）**：`{ blockIds: string[], blockMap: { [id]: { kind: "text"|"heading3"|"table"|"horizontalLine", text?: { kind, inlineElements: [{kind:"text"|"link"|"entry", text:{text}, color, bold, underline, entry:{id,count}}] }, table?: { rowIds, columnIds, cellMap: { "rowId_colId": { childIds } }, rowMap } } } }`。
- **表格解析步骤**（`parseWikiTable` wikiTableParser.ts:240）：第 0 行作列头 → 从第 1 行起、第 0 列作行标签 → 逐列 `extractCell` 得 `{label,value,highlighted}`，并累积 `entries` → 输出 `{ grid[][], columnHeaders[], entryGrid? }`。
- **输出结构**：`WikiRenderedBlock[]`，例如 `[{kind:"text", data:{kind:"heading3", segments:[{text:"普通攻击", bold:true}]}}, {kind:"params", data:[{label:"倍率", value:"120%", highlighted:false}]}, {kind:"materials", data:[…]}]`。

### 内部结构（行号区间）

| 区间 | 内容 |
| --- | --- |
| 3–32 | 导出类型定义 |
| 34–78 | `GREEK_TO_LATIN` 表、微符号常量、`normalizeName` 归一化 |
| 80–118 | `WIKI_COLOR_MAP`、`LEVEL_TO_COLUMN_INDEX`（等级 1–12 → 列索引 1–12） |
| 120–238 | 单元格提取：`extractCell`/`extractCellText`/`extractCellSegments`/`extractInlineSegments`/`segmentsToPlainText` |
| 240–356 | `parseWikiTable`、`isMaterialTable`（硬编码首行 id `pDCwBZ`/`CjgdQD`）、`isHeadingBlock`、`docContainsName` |
| 363–409 | `findContentIds` 两阶段查找 |
| 414–517 | `renderDocumentBlocks`：块遍历、升级材料章节跳过、talentRank/等级列取值、材料表分流 |
| 523–644 | 材料提取（单文档 / 按等级聚合） |
| 652–743 | 两个渲染入口 |

**备注**：无 Tauri 命令、无 HTTP 端点、无缓存；全部为对传入 Wiki 数据对象的同步转换，硬编码常量包括材料表首行 id（:306）、中文关键词“技能升级材料”“升级材料”（:435、:541）、等级上限 12（:608）、描述列列头“描述”（:477）。

## `src/utils/assetPath.ts`
**职责**：判断路径是否为打包进 WebView 的内置资源（`public/` 下的文件，如 `/assets/...`、`/games/...`、`/app-icon.png`）。
**导出**：`isBundledAssetPath(src: string | null | undefined): boolean`。
**主要依赖**：无（纯函数，零 IPC）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `DEVICE_FS_PREFIXES`（私有） | assetPath.ts:13 | 设备绝对路径前缀清单：`/data/`、`/storage/`、`/sdcard/`、`/mnt/`、`/system/`、`/home/`、`/Users/`、`/private/`、`/var/`、`/tmp/` 等 |
| `isBundledAssetPath(src)` | assetPath.ts:43 | 以 `/` 开头、非 `//`、不含 `\`，且**不命中**设备路径前缀时才返回 `true`；`http(s)://`、`blob:`、`data:`、Windows 盘符路径一律 `false` |

**备注**：Android（以及 Linux/macOS 桌面）后端返回的头像/缓存图是设备绝对路径（如 `/data/user/0/cn.msk_network.endprotocol/image_cache/avatars/xxx.png`），同样以 `/` 开头。此前 `Img`、`cacheManager.load`、`RemoteThumb` 各自用「以 `/` 开头」一刀切判定内置资源，会把设备路径当成 Web 资源塞给 `<img src>`（WebView 拼成 `http://tauri.localhost/data/...` → 404），头像只能退化成首字母。三处现统一复用本函数。

## `src/utils/imageCacheManager.ts`
**职责**：图片磁盘+内存缓存管理器（共 779 行）。以 blob URL 缓存本地/远程图片，支持引用计数、pin 保护、LRU 淘汰与延迟回收，并按**解码位图尺寸**记账内存占用；另提供配套 React hooks。

**导出**：类型 `CacheMode`；单例 `cacheManager`（`ImageCacheManager` 实例，类本身未导出）；hooks `useImageRequest`、`usePinImages`。

**主要依赖**：`@tauri-apps/api/core`（`invoke`）、`react`（`useEffect`/`useRef`）、`./assetPath`（`isBundledAssetPath`）。

### 导出符号表

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `CacheMode` | imageCacheManager.ts:4 | 类型：`"smart" \| "manual"`（smart 不限条数、靠引用计数 + pin 驱动驱逐，另有 `SMART_MAX_SIZE_MB=256` **内存**上限兜底；manual 按 `maxEntries`/`maxSizeMB` 受限） |
| `cacheManager` | imageCacheManager.ts:740 | 单例。内部方法与 IPC：`getCacheDir`:285 → `invoke("get_image_cache_dir")`（Promise 缓存）；`load` → 本地路径 `invoke("read_image_file", {path})` 转 Blob/`URL.createObjectURL`，`blob:`/`data:` 直接透传，`isBundledAssetPath` 判定的 Web 公共目录资源（如 `/assets/guide-snapshot/...`，设备绝对路径 `/data/user/0/...` 不算）直接按 URL 透传给浏览器（不走磁盘 IPC），`http(s)://` 转 `loadRemote`；`loadRemote`:396 → `invoke("download_image", {url, cacheDir, subDir:""})` + `invoke("read_image_file")`。另有 `configure`/`getConfig`/`getStats`/`getEntries`/`request`/`release`/`pin`/`unpin`/`holdReferenced`/`isHeld`/`loadMultiple`/`evictInactive` 及私有 `store`:335（统一登记 + 按位图记账）/`evictOne`/`evictFor`/`scheduleEviction`（20s 延迟回收） |
| `prefetch(urls)` | imageCacheManager.ts:496 | **预热**：把尚未在内存/在途/冷却期内的地址排进下载队列。**不持有引用**（不 `request`），失败静默忽略 —— 只让磁盘/内存缓存先有货，滚出视野后照常 LRU 驱逐。⚠️ 它**会**把图读成 Blob 并记账（按位图尺寸），只是不解码显示 |
| `isCached(path)` | :520 | 同步判断是否已在内存（blob 就绪）。`RemoteThumb`/`useCachedImage` 用它跳过「加载中」态，已缓存时不闪转圈 |
| `peek(path)` | :538 | 同步取出内存里的 blob URL（无则 `undefined`），顺带 `cancelEviction` + `touch`。**给首帧用**：`RemoteThumb` 拿它做 `useState` 惰性初值，网格重挂载时第一帧就画真图，不必等 effect |
| `isHeld(path)` | :637 | `pinned` 或引用计数 > 0 —— 即「马上就要被看到」。与私有 `isProtected` 判据相同，对外只服务于「首帧能不能直接画」，避免把几十张视口外缓存图一起上屏 |
| `holdReferenced()` | :602 | 把当前**所有仍被引用**的条目临时 `pin` 住，返回**本次由它按住**的那些（已被人 pin 的会跳过 —— `pinned` 是 `Set`，误收会让调用方 `unpin` 掉别人的保护）。用于离开瀑布流时兜住眼前一屏封面，防 20s 回收 |
| `getPendingCount()` | :547 | 在途加载数量（调试/开发者面板用） |
| `useImageRequest` | :742 | hook：按 `deps` 差量对新增路径 `cacheManager.request`、消失路径 `release`，卸载时释放全部 |
| `usePinImages` | :763 | hook：`paths.join(",")` 变化时 `pin`，清理时 `unpin` |

### 并发与失败策略（2026-12 新增）

| 常量 | 值 | 说明 |
| --- | --- | --- |
| `MAX_CONCURRENT_DOWNLOADS` | 4 | 同时进行的 `download_image` 上限。网格一屏几十张封面若全部同时 `invoke`，会打满后端连接池、反而让整批图「都在下载、一张都没出来」。排队后按挂载顺序依次下 |
| `FAILURE_COOLDOWN_MS` | 30000 | 失败后的冷却时间。失败**不进永久黑名单**（可能是临时抖动），冷却期内直接抛错不再打后端，避免滚动来回时对一张坏图反复请求 |
| `LOCAL_PATH_CACHE_LIMIT` | 2000 | `localPaths`（URL → 本地路径）容量上限，超出删最早 1/4 |

- **`localPaths` 的意义**：后端 `download_image` 即使命中磁盘缓存也要一次 IPC 往返；记住「这个 URL 已落到哪个文件」后，后续直接 `read_image_file`。只在下载成功后写入。
- **`prefetch` 与 `load` 走同一条路径**：队列、in-flight 去重、失败冷却全部复用，只是调用方不关心结果。⚠️ **不要再按「整份列表」调用它**：`prefetch` 不看可见性，会把视口外的封面也全部下载并**按位图尺寸记账**（读 Blob 时顺带解析文件头，不解码像素）。列表级预热已在 2026-12 从媒体推送页 / 搜索结果 / 作者主页移除，可见性预热改由 `RemoteThumb` 自己的 `IntersectionObserver` 负责（见 `ui_components.md`）。现在仍在使用它的只有详情弹窗的主力图预热（`feed-detail-view.tsx`，只挑前 2 张）。
- ✅ **记账的是「内存字节」，不再是文件大小**（2026-12 修正）：`store()` 用 `accountedBytesOf(bytes)` 计算额度，口径是 **解码位图（`宽 × 高 × 4`）+ 编码字节**。此前只记 Blob 长度，一张 `halfScreen`（580×871）JPEG 编码后仅约 100KB、解码后约 2MB（20 倍差），`SMART_MAX_SIZE_MB`（256MB）实际能放进 2600 张、真实内存 5.2GB，上限形同虚设，开发者面板也只显示几十 MB 的假数字。现在单条记账约 2.02MB，256MB ≈ 126 张半屏封面，够铺满十几屏。
- **尺寸从文件头读，不解码像素**：`readImageDimensions(bytes)` 解析 JPEG（顺段链找 SOF，跳过 0xC4/0xC8/0xCC）、PNG（IHDR）、GIF（逻辑屏）、WebP（VP8X/VP8L/VP8 三种子格式）、BMP 的固定偏移，微秒级且精确。**刻意不用 `new Image().decode()` 取尺寸** —— `prefetch` 本意是「让磁盘有货」，强解码会把预热变成「预解码一整屏位图」，反而制造内存峰值。
- **两道健全性闸门**：`MAX_PLAUSIBLE_SIDE=100000`、`MAX_PLAUSIBLE_PIXELS=4e7`（≈153MB 位图，必须**小于** 256MB 额度）。头解析没有校验和，一条坏数据若被当成 10000×10000 会凭空记入 400MB 并踢光缓存；而若闸门本身高于额度，一条「合法」的巨型条目会永久耗尽额度、让之后每次登记都重演驱逐。超限/解析失败一律退回只记编码字节 —— 少记远比打崩额度安全。
- 位图的**实际释放**仍依赖 `<img>` 被卸载或换回占位块（`RemoteThumb` 滚出 400px 缓冲带就做）；上限只兜底「已泄露的条目」。治内存要治「同时有多少张图处于解码状态」，调小上限只是让它更早重解码。

### 内部结构（行号区间）

| 区间 | 内容 |
| --- | --- |
| 1–56 | 导入、类型、常量（`SMART_MAX_ENTRIES=100`、`DEFAULT_MANUAL_MAX_SIZE_MB=100`、`SMART_MAX_SIZE_MB=256`、`BYTES_PER_PIXEL=4`、`MAX_PLAUSIBLE_SIDE=100000`、`MAX_PLAUSIBLE_PIXELS=4e7`、`MAX_CONCURRENT_DOWNLOADS=4`、`FAILURE_COOLDOWN_MS=30000`、`LOCAL_PATH_CACHE_LIMIT=2000`） |
| 57–242 | **图片尺寸头解析**（模块级纯函数，不依赖类状态）：`readImageDimensions`:97（格式分派）→ `readWebpDimensions`:140 / `readJpegDimensions`:179；`decodedBytesOf`:216（尺寸 → 位图字节，含两道健全性闸门）；`accountedBytesOf`:237（位图 + 编码字节，解析失败退回编码字节） |
| 243–304 | 类字段（含 `localPaths`/`failures`/`downloadQueue`）、缓存目录获取 `getCacheDir`:285、`configure`/`getConfig` |
| 306–358 | `getStats`:306 / `getEntries`:315 / `getEffectiveMaxSizeBytes`:354（smart 模式为 256MB 内存上限）；`store`:335 统一登记与记账（含重复登记防御） |
| 360–494 | `load`:360 与 `loadRemote`:396（in-flight 去重、失败冷却、`enqueueDownload` 并发队列、`rememberLocalPath`），两者落盘后都交给 `store()` |
| 496–544 | `prefetch`:496、`isCached`:520、`peek`:538 |
| 547–644 | `getPendingCount`:547；引用计数 `request`:551 / `release`:561；`pin`:576、`holdReferenced`:602、`unpin`:613、`isHeld`:637 |
| 641–738 | 延迟淘汰定时器 `cancelEviction`:641 / `scheduleEviction`:649、`isProtected`:666、`touch`:670、`evictOne`:683（返回是否驱逐成功；smart 模式跳过受保护项）、`evictFor`:706（无可驱逐项即收手，避免死循环）、`loadMultiple`:719、`evictInactive`:723 |
| 740–771 | 单例 `cacheManager`:740 与 hooks `useImageRequest`:742 / `usePinImages`:763 |

**备注**：invoke 命令仅三个：`get_image_cache_dir`、`read_image_file`（参数 `path`，返回**原始字节** `ArrayBuffer` —— `store()` 正是直接拿它解析尺寸，零额外 IPC）、`download_image`（参数 `url`/`cacheDir`/`subDir`，返回本地路径）。磁盘缓存目录由后端命令决定，前端不感知具体路径。无 HTTP 直连（远程图一律经后端下载）；错误仅 `console.error`（`getCacheDir` 内，:288），不写日志文件。

## `src/utils/imageLoader.tsx`
**职责**：懒加载图片组件 `Img`。用 `IntersectionObserver`（rootMargin 400px 预取）延迟触发 `cacheManager.load`，未就绪时渲染占位 div，同时持有缓存引用防止 blob URL 被回收；对 `public/` 内置资源（经 `isBundledAssetPath` 判定；Android 设备绝对路径 `/data/user/0/...` 会正确走读盘缓存）直接首帧渲染、跳过磁盘/远程缓存。

**导出**：组件 `Img`。

**主要依赖**：`./imageCacheManager`（`cacheManager`）、`./assetPath`（`isBundledAssetPath`）、`react`（`useState`/`useEffect`/`useRef`）、`clsx`。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `isBundledAsset`（私有） | imageLoader.tsx:14 | `isBundledAssetPath` 的别名，识别 `public/` 打包后的 `/assets/...` 静态路径并排除设备绝对路径 |
| `Img` | imageLoader.tsx:18 | props：`src` + `ImgHTMLAttributes` + `transparentPlaceholder?`。`resolvedSrc` 惰性初值在内置资源时直接取 `src`；effect 中内置资源直接 `setResolvedSrc(src)` 后 return，其余走 `cacheManager.request([src])` → `IntersectionObserver`（IO 不可用则立即加载）→ `cacheManager.load(src)` → `setResolvedSrc` → 渲染 `<img>`；卸载时 `disconnect` + `release([src])`。加载失败保持占位不报错 |

**备注**：无 Tauri 命令直调、无 HTTP 端点（全部委托给 `cacheManager`）；无缓存目录与日志写入。占位样式：默认 `bg-default-200 animate-pulse`，`transparentPlaceholder` 时 `bg-transparent`（:76–79）。

## `src/utils/imageTheme.ts`
**职责**：从图片**边缘**采样主题色，合成媒体舞台的 mica 底色（近黑/近白中性底 + 微弱主题色径向染色）。用于 `MediaPager` / 详情舞台 / 「下一条」预览层，替代原来的纯黑留边。
**导出**：类型 `ImageTheme`、`StageBackdrop`；函数 `edgeWeights`、`extractImageTheme`、`stageBackdrop`、`stageBackdropVars`、`clearImageThemeCache`。
**主要依赖**：`./logger`（`logDebug`）、浏览器 `Image` / `HTMLCanvasElement` / `getImageData`。**无 Tauri 命令、无 HTTP 请求**（图片来自 `imageCacheManager` 的 blob URL）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `SAMPLE_SIZE` | imageTheme.ts:37 | 64。采样画布边长，再大只是多花解码时间 |
| `EDGE_BAND` | :45 | 0.12。边带厚度占边长比例（64px 画布上约 7~8px）：太薄被描边/水印带偏，太厚退化成「全图平均」 |
| `ImageTheme` | :48 | `{ accent, chroma }`。`accent` 是边带主色 `#rrggbb`；`chroma` 是 oklch 彩度，低于 0.02 视为灰阶图、不染色 |
| `StageBackdrop` | :63 | `{ base, glow, tinted, chrome }`。`base` 近黑/近白底；`glow` 带透明度的主题色；`chrome` 是 9 个浮层控件的颜色 |
| `toHex` / `toLinear` | :80 / :88 | sRGB ↔ 十六进制；`toLinear` 是 oklch 变换用的线性化 |
| `chromaOf` | :101 | sRGB → oklch **只求彩度**（不求色相，省掉反向变换） |
| `edgeWeights` | :126 | 按 `object-contain` 算出图片在舞台上真正的绘制矩形，返回四条边的权重。⚠️ 权重 ∝ 该方向内缩量 × 边长，并加基础权重 1（比例一致时四边等权）。竖图左右边在屏幕外、上下边贴背景，反之亦然 |
| `sampleEdges` | 约 175 | 四条边带取平均。alpha < 8 跳过；半透明按 `alpha/255` 折减；**四角取 `max` 而不是求和**（否则角上像素被算两遍） |
| `extractImageTheme` | 约 220 | `(url, box?) => Promise<ImageTheme \| null>`。`new Image()` → `decode()` → `drawImage(…, 64, 64)` → `getImageData`。结果按「URL + 舞台比例粗桶」缓存，并发请求合流（`inflight`）；解码失败缓存 `null` 并降级为纯中性底 |
| `stageBackdrop` | 约 300 | `(theme, dark, forceDark?) => StageBackdrop`。底色 = `color-mix(in oklch, <accent> 12%, #0a0a0d / #fbfbfc)`；`glow` = accent 与黑（深色）或白（浅色）混合后的 22% 透明色。`forceDark` 强制走近黑分支（视频舞台用） |
| `stageBackdropVars` | 约 370 | 把成品配色摊成 `--stage-base` / `--stage-glow` + `chrome` 的 9 个 `--stage-*`，直接当 `style` 用 |
| `clearImageThemeCache` | 约 400 | 清空缓存（主题切换/调试用） |

**备注**：
- **为什么只采边缘**：`object-contain` 下留边紧贴画面边缘，眼睛看的是「边缘 → 留边」的过渡。整图平均色在「深色海报 + 中心亮主体」时会给出画面四角根本没有的颜色，接缝处就会跳。用户的原话是「主题色应当主要考虑与背景接壤部分」。
- **为什么底色不直接用主题色**：大面积高饱和色块会盖过画面（截图/文档图尤其明显），所以底色取极暗/极亮中性色 + 主题色色相微调 + 一层次级径向渐变 —— 即 mica 的做法。
- **采样不会被 CORS 污染**：图片走 `useCachedImage` → `cacheManager.load`（CDN 要 Referer，只能后端下载）→ **blob URL**，与页面同源，`getImageData` 不抛 `SecurityError`。⚠️ **不要**改成直接读 CDN URL。
- **缓存键含舞台比例**：同一 URL 在详情舞台与查看器里的留边方向不同，只按 URL 缓存会让先算的结果覆盖后一次。
- 消费方：`src/hooks/useStageBackdrop.ts`（React 侧）、`.lg-stage-mica`（`styles/globals.css`）。

## `src/utils/screenshotGalleryService.ts`
**职责**：终末地截图图库与 Rust OCR 子系统的 IPC 封装及返回类型。失败会记录到前端日志并继续向调用方抛错，由图库显示错误态。
**导出**：类型 `EndfieldScreenshot`、`EndfieldScreenshotGallery`、`ScreenshotOcrSource`、`ScreenshotOcrRecognition`、`BatchOcrItem`、`OcrModelInfo`、`OcrModelDownloadProgress`、`OcrStatus`；函数 `getEndfieldScreenshots`、`initializeScreenshotOcr`、`getScreenshotOcrModelInfo`、`getScreenshotOcrStatus`、`listenScreenshotOcrProgress`、`recognizeEndfieldScreenshot`、`recognizeEndfieldScreenshots`、`deleteEndfieldScreenshot`。
**主要依赖**：`@tauri-apps/api/core`（`invoke`）、`@tauri-apps/api/event`（`listen`）、`./logger`（`logError`）。

| 符号 | 说明 |
| --- | --- |
| `EndfieldScreenshot` | `{ name, path, sizeBytes, modifiedAt }`；`modifiedAt` 为 Unix 秒时间戳或 null |
| `EndfieldScreenshotGallery` | `{ directory, directoryExists, screenshots }` |
| `ScreenshotOcrSource` | `"footer"`（左下角页脚命中）或 `"full"`（整图回退） |
| `getEndfieldScreenshots` | `invoke("get_endfield_screenshots")`；失败记录日志后 rethrow |
| `initializeScreenshotOcr` | `invoke("initialize_ocr")`；**用户开启 OCR 后才调用**，由后端下载并校验模型/字典、创建可复用 ONNX Session |
| `getScreenshotOcrModelInfo` | `invoke("get_ocr_model_info")`；只读查询模型缓存状态，**不触发下载** |
| `getScreenshotOcrStatus` | `invoke("get_ocr_status")`；读取引擎状态（notInitialized/downloading/initializing/ready/failed） |
| `listenScreenshotOcrProgress` | 监听 `ocr-model-download-progress`，返回 `UnlistenFn`；图库显示模型/字典下载字节进度 |
| `recognizeEndfieldScreenshot` | `invoke("recognize_endfield_screenshot", { fileName })`；仅传文件名，不传图片字节或 Base64；返回 `{ uid, nickname, confidence, source }` |
| `BatchOcrItem` | `{ fileName, uid, nickname, confidence, source, error }`；单张失败时 `error` 非空而其余字段为空 |
| `recognizeEndfieldScreenshots` | `invoke("recognize_endfield_screenshots", { fileNames })`；**批量识别**，后端会话池并行（实测约 2.9x）。图库索引用它，而不是循环调用单张版 |
| `deleteEndfieldScreenshot` | `invoke("delete_endfield_screenshot", { fileName })`；只传文件名，不传任意路径；失败记录日志后 rethrow |

## `src/utils/screenshotGalleryOcr.ts`
**职责**：终末地截图 OCR 开关与索引适配层。通过 `screenshotGalleryService` 调用 Rust PP-OCRv5 Mobile Recognition；以文件名、修改时间和大小缓存识别结果，刷新时只处理新建或变更截图。OCR 默认关闭，开关状态持久化在 `ConfigService`。
**导出**：常量 `OCR_ENABLED_CONFIG_KEY`；类型 `ScreenshotOcrEntry`、`ScreenshotOcrIndex`；函数 `indexEndfieldScreenshots`、`computeScreenshotOcrPending`、`readScreenshotOcrIndex`、`cancelScreenshotOcrIndex`、`resetScreenshotOcrIndex`、`getScreenshotOcrEnabled`、`setScreenshotOcrEnabled`。
**主要依赖**：`screenshotGalleryService`（初始化/识别 IPC）、`configService`（开关持久化）、`logger`、`localStorage`（版本化索引缓存）。

| 符号 | 说明 |
| --- | --- |
| `OCR_ENABLED_CONFIG_KEY` | `"screenshot_ocr_enabled"`；缺省视为 `false`（默认关闭） |
| `ScreenshotOcrEntry` | `{ modifiedAt, sizeBytes, uid, nickname, source? }`；无法识别的字段为 `null` |
| `ScreenshotOcrIndex` | `{ entries, failedCount }` |
| `indexEndfieldScreenshots` | 复用 PP-OCRv5 版本缓存，对新/变更截图**按 `BATCH_SIZE`（8）分块调用批量识别**并回报进度；块内并行、块间顺序，每块结束增量回填索引。整块失败只把该块计为失败并继续下一块。识别索引写入 `localStorage` |
| `computeScreenshotOcrPending` | 返回仍需扫描的截图（按「文件名 + 修改时间 + 大小」判断缓存是否新鲜）。**调用方必须在进入忙碌态之前用它判断**：全部命中缓存时直接回填、不要点亮进度条，否则会「亮一帧又灭」= 用户看到进度条闪一下 |
| `readScreenshotOcrIndex` | 同步读取本地缓存，供 OCR 关闭时展示已有结果（不发请求、不跑推理） |
| `cancelScreenshotOcrIndex` | **关闭开关时调用**：递增轮次号让当前一轮尽快收尾并落盘，但**保留**已识别结果。不删缓存 |
| `resetScreenshotOcrIndex` | 彻底丢弃缓存（`localStorage.removeItem`）。只在用户明确要重扫时用，关闭开关**不走**这里 |
| `getScreenshotOcrEnabled` / `setScreenshotOcrEnabled` | 读写开关；读取侧把「缺失」规范化为 `false` |

**备注**：图片像素与识别均在本机处理，不上传截图；Rust 后端按需从配置的 HTTPS 模型源下载模型与字典并校验 SHA-256。缓存键版本号跟着识别结果语义走——v3 起改为「UID + 最近昵称」的新解析规则，v2 缓存（大量 `uid` 为 null）因此整体作废重算。

**关闭开关不丢索引**：早期实现关闭时 `clearScreenshotOcrIndex()` 删缓存并清空 state，导致「关一下再开」要整批重扫。现在取消只表示「别再扫新的」，已经认出来的条目会由当前一轮在退出前落盘，内存中的 `screenshotIndex` 也保留，因此**关闭期间筛选照常可用**，重新打开时只补扫新增/变更的图。只有 `resetScreenshotOcrIndex` 会真正删除缓存。

## `src/utils/skillDescParser.tsx`
**职责**：技能描述标记语言解析器（共 187 行）。把游戏内 `{param:format}` 占位符与 `<@ba.xxx>`/`<#ba.xxx>`/`<@tips.xxx>` 颜色标记转换为带内联样式的 HTML，并提供直接渲染的 React 组件。

**导出**：函数 `parseSkillDescription`；组件 `SkillDescription`。

**主要依赖**：无（无网络、无 IPC；仅正则字符串处理 + React）。

### 导出符号表

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `parseSkillDescription` | skillDescParser.tsx:128 | 参数 `(text: string, params?: Record<string,string>)`，返回 HTML 字符串。步骤：① `replaceParams` 替换占位符；② `\n` → `<br/>`；③ `<@ba.(\w+)>(.*?)</>` → `<span class="ba-tag ba-at-…" style="color…">`；④ `<#ba.…>` → `ba-hash-…`；⑤ `<@tips.…>` → `ba-tips-…`。未知名 tag 颜色回退 `#FFFFFF` |
| `SkillDescription` | skillDescParser.tsx:174 | React 组件，props `{description, params?, className?}`；内部调 `parseSkillDescription` 后用 `dangerouslySetInnerHTML` 输出到 `<div class="skill-description …">` |

### 输入/输出样例

- **输入**：`"对目标造成 {0.15:0%} 灼热伤害\n<@ba.fire>灼热</>，<#ba.consume>消耗 {talent_1+1:0} 层"`，`params = {"0.15":"0.15", "talent_1":"2"}`（实际以描述文本中的参数名为键）。
- **参数表达式**（`replaceParams` :69–120）：`{name:format}`、`{1-name:format}`（数字前缀回退查找）、`{100*name:format}`（乘法）、`{name+1:format}`（加法）；`format` 以 `%` 结尾则 ×100 取整加 `%`（`formatParamValue` :42），含 `.` 则按小数位数取精度，否则四舍五入为整数；参数缺失时原样保留。
- **输出**：`"对目标造成 15% 灼热伤害<br/><span class=\"ba-tag ba-at-fire\" style=\"color: #E74C3C; font-weight: bold;\">灼热</span>，…"`。

### 内部结构（行号区间）

| 区间 | 内容 |
| --- | --- |
| 7–34 | `TAG_COLORS`（`@ba.` 属性 7 项、`#ba.` 状态 13 项、`@tips.` 2 项） |
| 42–61 | `formatParamValue` 数值格式化 |
| 69–120 | `replaceParams` 占位符替换（含乘/加表达式与数字前缀回退） |
| 128–163 | `parseSkillDescription` 五步转换 |
| 168–187 | `SkillDescription` 组件 |

**备注**：无 Tauri 命令、无 HTTP 端点、无缓存、无日志。输出为 `dangerouslySetInnerHTML` 直插的 HTML（源自服务端描述文本，未做额外转义）。

## `src/utils/logger.ts`
**职责**：前端日志门面（共 268 行）。四级日志（DEBUG/INFO/WARN/ERROR）统一路由到控制台（带颜色 `%c` 样式）与 `localStorage` 持久化，内存环形缓冲区保留最近 5000 条，并可与后端日志合并输出；低于当前 `minLevel` 的日志在入口处直接丢弃。默认级别为 INFO，未开启开发者模式时不会产生 DEBUG 日志。

**导出**：`enum LogLevel`、`interface LoggerConfig`、`interface LogEntry`、`parseLogLevel`、`logLevelToConfigValue`、默认单例 `logger`、便捷函数 `logDebug`/`logInfo`/`logWarn`/`logError`（`class Logger` 本身未导出）。

**主要依赖**：无外部依赖；写入目标为浏览器 `console` 与 `localStorage`（key `app_logs`）。

### 导出符号表

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `LogLevel` | logger.ts:1 | 枚举 `DEBUG=0, INFO=1, WARN=2, ERROR=3` |
| `LoggerConfig` | logger.ts:15 | `{enableConsole, enableLocalStorage, minLevel, maxStorageSize}` |
| `LogEntry` | logger.ts:22 | `{timestamp, level, message, module, source:"frontend"\|"backend", data?}` |
| `parseLogLevel` | logger.ts:39 | 把数字、数字字符串或 `"debug"/"info"/"warn"/"error"` 配置值解析为 `LogLevel`，默认回退 INFO |
| `logLevelToConfigValue` | logger.ts:69 | 把 `LogLevel` 转成配置持久化字符串（小写） |
| `logger`（default） | logger.ts:261 | `Logger` 单例，方法见下表 |
| `logDebug` / `logInfo` / `logWarn` / `logError` | logger.ts:265–268 | 分别代理 `logger.debug/info/warn/error` |

### 日志级别方法与写入目标

| 方法 | 位置 | 级别 | 写入目标 |
| --- | --- | --- | --- |
| `logger.debug(message, data?, module?)` | logger.ts:220 | DEBUG | ① 内存缓冲 `memoryBuffer`（上限 5000，超出裁剪头部）② `console.debug`（`%c` 青色 `#00BCD4` 样式前缀，受 `enableConsole`）③ `localStorage["app_logs"]`（上限 `maxStorageSize` 默认 1000 条，受 `enableLocalStorage` 且 `typeof window!=="undefined"`） |
| `logger.info(...)` | logger.ts:224 | INFO | 同上，`console.info`，绿色 `#4CAF50` |
| `logger.warn(...)` | logger.ts:228 | WARN | 同上，`console.warn`，橙色 `#FF9800` |
| `logger.error(...)` | logger.ts:232 | ERROR | 同上，`console.error`，红色 `#F44336` |
| `isEnabled(level)` | logger.ts:142 | — | `level >= config.minLevel`，写日志前统一过滤 |
| `getLogs()` | logger.ts:236 | — | 返回 `memoryBuffer` 浅拷贝 |
| `getPersistedLogs()` | logger.ts:241 | — | 读取 `localStorage["app_logs"]` 中的持久化日志（上限 1000 条），供崩溃诊断导出跨重载使用 |
| `getAllLogs(backendLogs=[])` | logger.ts:245 | — | 后端日志 + 内存日志按 `timestamp.localeCompare` 合并排序（后端日志由调用方通过后端命令另行获取后传入，本文件不发命令） |
| `clearLogs()` | logger.ts:251 | — | 清空内存缓冲并 `localStorage.removeItem("app_logs")` |
| `updateConfig(config)` | logger.ts:256 | — | 合并更新运行时配置（`minLevel` 由 `logSettings.ts` 在启动 / 开发者模式变化时写入） |

### 内部结构（行号区间）

| 区间 | 内容 |
| --- | --- |
| 1–73 | 枚举、类型、解析函数、默认配置（`minLevel: INFO`、`maxStorageSize: 1000`） |
| 74–261 | `Logger` 类：截断、时间戳/颜色、`writeLog` 路由、localStorage 读写 |
| 261–268 | 单例与便捷函数 |

**备注**：**不写入文件，也不调用任何 Tauri 后端命令**（后端级别同步由 `logSettings.ts` 调用 `set_log_level`）；持久化仅 `localStorage`（key `app_logs`）。控制台前缀为 `[HH:mm:ss.mss] [LEVEL] [module]`（仅时间，缩短输出），DEBUG 消息超过 600 字符、`data` 序列化超过 1200 字符时自动截断。默认 `module` 为 `"frontend"`。跨模块调用约定为 `(message, data?, module?)`。

## `src/utils/logSettings.ts`
**职责**：日志级别与开发者模式的桥接层（共 75 行）。启动时读取 `developer_mode` 与 `log_level`，计算生效级别并同时应用到前端 `logger` 与后端 `set_log_level` 命令；监听 `developerModeChange` 事件即时切换。

**导出**：常量 `LOG_LEVEL_CONFIG_KEY`（`"log_level"`）、`resolveEffectiveLogLevel`、`handleDeveloperModeChange`、`setLogLevel`、`initLogSettings`。

**主要依赖**：`@tauri-apps/api/core`（`invoke`）、`@/utils/configService`（`getConfig`/`setConfig`）、`@/utils/logger`（`logger`、`LogLevel`、`parseLogLevel`、`logLevelToConfigValue`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `LOG_LEVEL_CONFIG_KEY` | logSettings.ts:10 | 与后端共享的配置键，值 `"debug"｜"info"｜"warn"｜"error"` |
| `resolveEffectiveLogLevel(devMode, level)` | logSettings.ts:17 | 开发者模式关闭时返回 `max(level, INFO)`，保证 DEBUG 不输出 |
| `handleDeveloperModeChange(enabled)` | logSettings.ts:36 | 更新模块内开发者模式状态并立即应用级别 |
| `setLogLevel(level)` | logSettings.ts:42 | 持久化 `log_level` 后应用级别（开发者页面调用） |
| `initLogSettings()` | logSettings.ts:52 | 幂等初始化：并行读取 `developer_mode` / `log_level` → 应用 → 注册 `developerModeChange` 监听 |

**备注**：**配置键** `developer_mode`、`log_level`；**invoke** `set_log_level`（参数 `{ level }`）；**窗口事件** `developerModeChange`（`detail.enabled`）。浏览器环境（无 Tauri）时 invoke 失败会静默忽略。

## `src/utils/overlayScrollbar.ts`
**职责**：细滚动条初始化器。扫描文档中 `overflow-y: auto/scroll` 的元素并打上 `data-ovs` 标记（**只加标记、不改 `overflow-y`**），由 `globals.css` 把滚动条收窄成 `thin`；用 `MutationObserver` 持续接管后续新增的可滚动节点。

**导出**：函数 `initOverlayScrollbar`。

**主要依赖**：浏览器 DOM API（`getComputedStyle`、`MutationObserver`、`requestAnimationFrame`），无 Tauri/网络依赖。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `initOverlayScrollbar` | overlayScrollbar.ts:37 | 幂等初始化（模块级 `inited` 标志）：全量 `document.querySelectorAll("*")` 扫描并 `attach`；随后监听 `document.documentElement` 的 `childList+subtree` 变更，每次变更在 `requestAnimationFrame` 中重扫 |

**退出标记 `data-no-ovs`**：`attach` 遇到带 `data-no-ovs` 的元素直接跳过。用途是**不要可见滚动条**的容器（设置页左侧分区栏）——被接管后 `[data-ovs] { scrollbar-width: thin }` 会把全局隐藏的滚动条恢复出来。注意标记必须落在**真正的滚动容器**上：标在只负责玻璃材质的父元素上无效，因为父元素通常是 `overflow-hidden`，`isScrollable` 就不会命中它。

**⚠️ 不要再把 `overflow-y` 设成 `overlay`**：该值已废弃并**退化为 `auto` 的别名**（MDN 明确标注 legacy alias、劝阻在新代码中使用）。退化后滚动条重新**占用布局宽度**（125% DPI 实测 17px，`SM_CXVSCROLL`），表现为页面右侧凭空少掉一条、内容被挤窄；同时样式里 `[data-ovs]` 原先写的是 `scrollbar-width: auto`（同样是按平台默认宽度 = 17px），两个问题叠加就是「右边空了一块 + 滚动条显示不正常」。现在只加标记，宽度由 CSS 的 `thin` 统一收窄。

### 内部结构（行号区间）

| 区间 | 内容 |
| --- | --- |
| 7–10 | `isScrollable`：仅处理 `overflow-y` 为 `auto`/`scroll` 的元素 |
| 12–20 | `attach`：写入 `style.overflowY = "overlay"` 并打 `data-ovs` 属性 |
| 22–37 | 初始化状态与 `MutationObserver` 守护 |

**备注**：无 Tauri 命令、无 HTTP 端点、无缓存、无日志写入；仅写 `data-ovs` 属性（不再改内联样式）。

## `src/utils/startupProgress.ts`
**职责**：管理主窗口 Splash 的首屏启动进度；汇总初始化阶段以及显式跟踪的初始异步任务，并在任务静稳后完成进度动画、淡出静态 Splash。新增 45 秒超时看门狗与失败操作面板（导出诊断日志/打开日志目录/重新加载）。淡出时会**等待 `index.html` 的启动动画末帧站住**（`window.__endprotocolSplash.onSettled`）再 crossfade，避免「Logo 还在变形 → 主界面直接跳出来」的割接。

**导出**：`armStartupTimeout`、`setStartupPhase`、`beginStartupTracking`、`trackStartupTask`、`failStartup`、`abortStartup`。

**主要依赖**：`@/i18n`、浏览器 DOM API（更新 `index.html` 中的 `#startup-splash*` 元素）；失败按钮点击时动态导入 `./diagnostics`。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `STARTUP_TIMEOUT_MS` | startupProgress.ts:3 | 45 秒启动超时 |
| `SPLASH_CROSSFADE_MS` | startupProgress.ts:9 | 动画末帧 → 主界面的 crossfade 时长（420ms） |
| `SplashController`（类型） | startupProgress.ts:32 | `window.__endprotocolSplash` 的形状：`settled` / `onSettled` / `durationMs` / `setDuration` |
| `dismissSplash()`（私有） | startupProgress.ts:104 | 收起 Splash：动画未播完时挂 `onSettled` 等末帧（另有 1.2s 兜底超时），否则立即淡出 |
| `armStartupTimeout` | startupProgress.ts:117 | 重置并启动 45 秒看门狗；超时后停止跟踪，按 `pendingTasks` 显示未完成请求数或通用卡死提示，并展示 Splash 操作按钮。`main.tsx` 在配置初始化前调用一次，覆盖 `invoke` 永不返回、React 未挂载的卡死场景 |
| `setStartupPhase` | startupProgress.ts:187 | 启动完成后忽略；设置本地化状态文案。**`value`（历史进度值）不再被渲染** —— 右下角的圆环是常转的加载指示器，不显示百分比；保留参数是为了不改调用方（`main.tsx` 等）的签名 |
| `beginStartupTracking` | startupProgress.ts:140 | React 挂载后开启任务计数，设定加载中/完成文案并重置超时看门狗 |
| `trackStartupTask` | startupProgress.ts:149 | 统计启动阶段 Promise；任务完成后不吞异常，并重置 650ms 静稳计时 |
| `finishWhenIdle`（私有） | startupProgress.ts:33 | 无待处理任务且持续静稳 650ms 后设为 100%、清理计时器、淡出并移除 Splash |
| `renderProgress`（私有） | startupProgress.ts:41 | 只更新右下角的**加载状态文案** —— 那个圆环是常转的加载指示器，不表示具体进度，因此这里不写任何进度数值 |
| `failStartup` | startupProgress.ts:166 | 关闭启动跟踪并在 Splash 错误面板显示初始化错误与详情 |
| `abortStartup` | startupProgress.ts:175 | 外部中止（API 熔断）时收起 Splash，让 React 崩溃弹窗可见 |

**备注**：启动进度由 `index.html` 提供纯静态 UI，因此 React 配置初始化之前也不会显示空白页；`showStartupFailure`（私有）把 `#startup-splash-error` 面板解除隐藏，按钮文案来自 `crash.*` i18n 键。超时/失败都不会一直卡住：超时面板可直接导出诊断日志或重新加载；API 熔断时由 `crashReporting` 调用 `abortStartup` 后弹出阻塞提示。

## `src/utils/splashAnimation.ts`
**职责**：启动过场动画的品牌标记**矢量几何与时间轴常量**。`index.html` 的内联 SVG/脚本直接使用这些常量（路径数据不便在 HTML 里手写易错，故集中导出）。

**导出**：`SPLASH_BLUE`、`SPLASH_GREEN`、`SPLASH_BLUE_HI`、`SPLASH_GREEN_HI`、`SPLASH_BLUE_LO`、`SPLASH_GREEN_LO`、`SPLASH_BLUE_EDGE`、`SPLASH_GREEN_EDGE`、`SPLASH_SHAPE_BLUE`、`SPLASH_SHAPE_GREEN`、`SPLASH_SPINE_BLUE`、`SPLASH_SPINE_GREEN`、`SPLASH_SPINE_LENGTH_BLUE`、`SPLASH_SPINE_LENGTH_GREEN`、`SPLASH_BAND_WIDTH`、`SPLASH_MASK_WIDTH`、`SPLASH_MASK_BLUR`、`SPLASH_SEPARATION`、`SPLASH_AXIS_X`、`SPLASH_AXIS_Y`、`SPLASH_DURATION_MS`、`SPLASH_INTRO_MS`、`SPLASH_NAME_START_MS`、`SPLASH_NAME_MS`、`SPLASH_LINE_GROW_MS`、`SPLASH_HUD_MS`、`SPLASH_HOLD_MS`、`SPLASH_FADE_MS`、`easeOutCubic`、`easeInOutCubic`。

**主要依赖**：无（纯常量与纯函数）。

| 符号 | 说明 |
| --- | --- |
| `SPLASH_SHAPE_BLUE` / `SPLASH_SHAPE_GREEN` | Logo 两半的**填充轮廓**（128×128 viewBox 的三次贝塞尔路径），即动画里「被揭开」的那一层 |
| `SPLASH_SPINE_BLUE` / `SPLASH_SPINE_GREEN` | Logo 两半的**中心线**，遮罩描边与细线共用；起点落在 Logo 中心互锁的一端，揭开因此从中心向外辐射。中心线**不做任何外延**——遮罩描边用圆头帽，圆帽本身就覆盖了楔形断口 |
| `SPLASH_BLUE` / `SPLASH_GREEN` | 品牌色，采样自 `src-tauri/icons/icon.png`（`#346CE4` / `#20B080`） |
| `SPLASH_BLUE_EDGE` / `SPLASH_GREEN_EDGE` | 细线色：同色系提亮，与填充同明度体系，收尾时融入填充 |
| `SPLASH_MASK_WIDTH` / `SPLASH_MASK_BLUR` | 遮罩描边宽度（比带宽每侧宽 3.2 单位）与羽化半径（2.4 单位） |
| `SPLASH_AXIS_X` / `SPLASH_AXIS_Y` / `SPLASH_SEPARATION` | 两块 Logo 的分离轴与局部收拢的位移量 |
| `SPLASH_DURATION_MS` 等 | 时间轴：Logo 核心入场**固定** 3000ms、名称入场 2000ms 起、时长 1400ms、细线从零长到完整 420ms、默认总时长 3600ms、右下角进度区入场 320ms、稳定停留 200ms、末帧过渡 750ms |
| `easeOutCubic` / `easeInOutCubic` | 缓动函数（动画中只用 `easeOutCubic`，无 linear 段） |

**备注**：路径数据由提取脚本从**真实图标光栅化**后生成并用 IoU 校验（填充轮廓 IoU ≈ 0.975，两半合并 ≈ 0.975；遮罩描边宽度已验证在完全揭开时覆盖 100% 的填充像素）。几何变更时必须重新生成并复核 IoU，不要手工编辑路径字符串。
## `src/utils/splashSettings.ts`
**职责**：启动过场动画的**可配置项**——总时长（2–4 秒，0 = 关闭动画），持久化到 app config，并应用到 `index.html` 的动画控制器。

**导出**：`SPLASH_DURATION_CONFIG_KEY`、`DEFAULT_SPLASH_DURATION_MS`、`MIN_SPLASH_DURATION_MS`、`MAX_SPLASH_DURATION_MS`、`clampSplashDuration`、`loadSplashDuration`、`saveSplashDuration`、`applySplashDuration`。

**主要依赖**：`@/utils/configService`（`getConfig`/`setConfig`）、`@/utils/splashAnimation`（`SPLASH_DURATION_MS` 默认值）。

| 符号 | 说明 |
| --- | --- |
| `SPLASH_DURATION_CONFIG_KEY` | 配置键 `splash_duration_ms`（非机密，走通用 `set_config`） |
| `clampSplashDuration(value)` | 把任意输入夹到 2000–4000ms；`0`（关闭）单独放行；非法值回落到默认 |
| `loadSplashDuration()` | 读取已保存的时长；读取失败回落到默认值，**绝不因配置问题卡住启动** |
| `saveSplashDuration(value)` | 持久化（写入失败不影响本次启动） |
| `applySplashDuration(value)` | 把时长写进 `window.__endprotocolSplash`；控制器尚未挂上时返回 `false`，调用方稍后重试 |

**备注**：总时长为 0 时，`index.html` 的动画脚本会隐藏 Logo、名称与进度区并立即置 `settled`，Splash 只剩文案。总时长**只影响末帧停留多久**，核心入场固定为 `SPLASH_INTRO_MS`（3000ms）、名称入场的起点与时长也是固定的 —— 配置是异步读到的，若让它影响揭开过程，姗姗来迟的配置就会造成跳变或变速。`main.tsx` 在第一帧之前读取并应用该配置。

⚠️ 遮罩的 `stroke-dasharray` 必须是 **`1000 2000`**（亮 1000 + 暗 2000），不能是 `1000 1000`：路径长 1000，图案每 2000 单位重复一次，`dashoffset=1000` 时下一个 dash 正好落在路径终点上，圆头帽会在那一端画出一个楔形色块（外侧两端的闪烁碎片）。间隔拉到 2000 后下一个 dash 永远够不到终点，泄漏归零，其它帧行为不变。


## `src/utils/crashReporting.ts`
**职责**：前端崩溃处理中枢（约 407 行）。安装 `error` / `unhandledrejection` 全局监听（先滤掉浏览器的 `ResizeObserver loop` 告警），接收后端 `app:crash` 与 API 熔断 `app:api-health` 事件，维护当前崩溃报告与订阅者；同时提供错因启发式判断、报告文本格式化与上次运行崩溃报告载入。

**导出**：类型 `CrashSource`、`ApiFailureKind`、`ApiHealthSnapshot`、`BackendCrashEvent`、`CrashReport`、`CrashDiagnosis`；函数 `subscribeCrashReports`、`getCurrentCrashReport`、`showCrashReport`、`dismissCrashReport`、`reportCrash`、`installCrashHandlers`、`loadPendingCrashReports`、`diagnoseCrash`、`formatCrashReport`。私有：`currentReport`、`reportCounter`、`listeners`、`lastSignature`、`BENIGN_WINDOW_ERROR`、`isBenignWindowError`、`handleApiBlocked`、`checkApiHealth`。

**主要依赖**：`@tauri-apps/api/core`（`invoke`）、`@tauri-apps/api/event`（`listen`）、`@/i18n`、`./logger`、`./diagnostics`、`./accountAvailability`（动态导入）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `CrashReport`（interface） | :43-54 | `id`、`title`、`message`、`detail?`、`stack?`、`source`、`timestamp`、`fatal`、`api?`、`crashPaths?` |
| `reportCrash(input)` | :118 | 先 `logger.error("[Crash]...")`，相同来源+消息 2 秒内去重，然后写入当前报告并通知订阅者 |
| `isBenignWindowError(message)`（私有） | :184 | 匹配 `/resizeobserver loop/i`：Chromium / WebView2 把 ResizeObserver 告警也当作 `window` error 派发，它不是故障（错因启发式还会把它误判成 API 熔断），只写 `logger.debug` 不上报 |
| `installCrashHandlers()` | :189 | 幂等安装 `window.error` / `unhandledrejection`（两者都先过 `isBenignWindowError`）；`listen("app:api-health")`、`listen("app:crash")`；启动后 1.5s/6s 轮询 `get_api_health` 兜底 |
| `handleApiBlocked(snapshot)`（私有） | :136 | 动态调用 `startupProgress.abortStartup` 收起 Splash（**允许不获取账户数据也进入应用**），把账户标记为不可用（`accountAvailability.setAccountUnavailable`，原因由 `reasonFromApiKind` 映射），并生成**非致命** API 熔断报告（可关闭）；`kind === "device_fingerprint"` 时使用 `crash.api_fingerprint_body`（重启电脑 + 同步时区） |
| `loadPendingCrashReports()` | :258 | 启动时调用 `get_pending_crash_reports`，把最近一条报告包装成「上次运行异常退出」提示 |
| `diagnoseCrash(report)` | :278 | 依据 `api.kind`（`device_fingerprint` → `crash.cause_fingerprint` / `crash.suggestion_fingerprint`）、错误文本正则（sign/timestamp、网络、认证、权限、解析、5xx）返回 `causeKey` + `suggestionKeys`（i18n 键） |
| `formatCrashReport(report)` | :390 | 拼接时间、来源、消息、详细栈、API 状态与崩溃文件路径，供复制/导出 context 使用 |

**备注**：`CrashSource` 为 `window / unhandled-rejection / react / api / backend-panic / startup`；`ApiFailureKind` 含 `device_fingerprint`（数美设备指纹接口连续失败），`app:api-health` payload 与 `ApiHealthSnapshot` 对齐（后端 `snake_case`），`app:crash` payload 含 `report_path`。该模块本身不渲染 UI，由 `src/components/crash-report-host.tsx` 订阅展示。**`ResizeObserver loop` 告警不走弹窗**：图表自适应（`gacha-stat-charts.tsx` / `gacha-pity-chart.tsx`）等 ResizeObserver 回调在交付周期里写 DOM 时浏览器会派发该 error 事件，此前会被当成「应用遇到问题」弹出（并被误诊为服务端故障，只能重新加载关掉），现在仅 DEBUG 记日志。

## `src/utils/accountAvailability.ts`
**职责**：账户数据不可用的全局状态（约 178 行）。账户数据获取频繁失败时，应用仍可正常进入，但账户页/侧边栏据此展示「账号不可用」与「重新登录」；状态通过 `sessionStorage`（键 `account_unavailable_state`）跨页面与刷新保留，并提供订阅机制通知 UI 更新。另含重登录结果解析纯函数 `parseAccountMismatch`。

**导出**：类型 `AccountUnavailableReason`（`"auth" | "network" | "fingerprint" | "unknown"`）、`AccountAvailability`（`{ reason, message, since }`）；函数 `getAccountAvailability`、`loadAccountAvailability`、`setAccountUnavailable`、`clearAccountUnavailable`、`subscribeAccountAvailability`、`parseAccountMismatch`、`reasonFromApiKind`。

**主要依赖**：`./logger`（`logDebug` / `logError`）、浏览器 `sessionStorage`。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `AccountUnavailableReason` / `AccountAvailability` | :10 / :12 | 原因字面量联合类型与状态结构（`message` 为最近一次失败详情，`since` 为首次标记时间） |
| `getAccountAvailability()` | :78 | 同步读取当前状态；首次调用会从 `sessionStorage` 恢复并做字段归一（非法 `reason` 归为 `unknown`） |
| `loadAccountAvailability()` | :84 | 确保已从 `sessionStorage` 恢复（返回 `Promise<void>`），供 `main.tsx` 在渲染前 `await` |
| `setAccountUnavailable(reason, message?)` | :96 | 标记不可用并持久化；`reason`+`message` 未变化时不重复通知；保留原始 `since` |
| `clearAccountUnavailable()` | :120 | 账户恢复可用（重新登录成功 / 刷新成功）时清空状态并持久化 |
| `subscribeAccountAvailability(listener)` | :130 | 注册状态变化回调，返回取消订阅函数 |
| `parseAccountMismatch(errorMessage?)` | :146 | 重登录身份校验：解析后端 `error_message` 的 `ACCOUNT_MISMATCH:<实际userId>` 前缀；不是该错误返回 `null`，是则返回实际登录到的 userId（可能为空串）。写入前由后端 `complete_login_from_token` 比对 `expected_user_id` 拦截，前端在 `add-account-modal.tsx` 据此展示「账户不匹配」且不调用 `saveSklandAccount` |
| `reasonFromApiKind(kind)` | :162 | 把后端 API 熔断 `kind` 映射为原因：`clock_skew`/`signature`/`device_fingerprint` → `fingerprint`（重启电脑+同步时区）、`auth` → `auth`、`network`/`server`/`parse` → `network`、其余 → `unknown` |

**备注**：写入方为 `src/utils/accountService.ts`（请求失败 / 成功时）与 `src/utils/crashReporting.ts`（`app:api-health` 事件、启动轮询）；读取方为 `src/pages/account.tsx`、`src/components/dashboard-sidebar.tsx`、`src/components/me-page.tsx`（窄屏「我的」页过期卡片）；`src/main.tsx` 在渲染前调用 `loadAccountAvailability`。`parseAccountMismatch` 的使用方为 `src/components/add-account-modal.tsx`（窄屏重登录）。i18n 键前缀 `settings.account.account_unavailable_*`、`me.relogin_mismatch_*`。无 IPC 调用。

## `src/utils/roleGame.ts`
**职责**：**「角色 → 所属游戏」的带 TTL 缓存解析器**。卡片要先知道角色属于哪个游戏，才能决定调终末地的 `query_role_data` 还是明日方舟的 `get_arknights_player_info`；但卡片渲染时账户列表往往还没加载完，直接在 `fetchData` 里 await 一次 `getAccounts()` 会让每张卡片都发一遍 IPC。
**导出**：`invalidateRoleGameCache`、`peekAccounts`、`peekRoleGame`、`resolveRoleGame`。
**主要依赖**：`@/utils/accountService`（`getAccounts`、`Account`、`GameId`）、`@/utils/logger`（`logError`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `CACHE_TTL_MS` | roleGame.ts:21 | 缓存有效期 30 秒 |
| `cache` / `inflight` | roleGame.ts:23-24 | 模块级缓存（`{at, accounts}`）与进行中的请求 Promise |
| `invalidateRoleGameCache()` | roleGame.ts:27 | 清空缓存与在途请求；`accountChanged` 事件会自动调用 |
| `peekAccounts()` | roleGame.ts:32 | 同步读缓存里的账户列表（**不触发 IPC**） |
| `peekRoleGame(roleId)` | roleGame.ts:41 | 同步读某角色的游戏标识；缓存未命中返回 `undefined` |
| `resolveRoleGame(roleId)` | roleGame.ts:55 | 解析角色所属游戏；缓存缺失时拉一次账户列表。角色不在列表里（未绑定/已解绑）时按终末地处理，与后端 `models::role::GAME_ENDFIELD` 默认一致 |

**备注**：模块加载时注册 `window.addEventListener("accountChanged", invalidateRoleGameCache)` —— 切换账户后缓存立刻失效，避免拿旧的游戏标识去分流。无 Tauri `invoke`（间接经 `getAccounts`）。

## `src/utils/attendanceService.ts`
**职责**：**签到动作的共享实现**（卡片与签到页面共用）。

> 为什么存在：签到卡片早先自己写了 `handleSignIn`，而签到页面只渲染只读奖励面板，导致 **页面上没有任何签到按钮、点击无效**。两个游戏的分流、幂等判定、提示文案若各写一遍必然漂移，故收敛到这里。

**导出**：`AttendanceGame`、`resolveAttendanceGame()`、`fetchAttendanceRaw()`、`performAttendanceSignIn()`、`signInWithFeedback()`。
**主要依赖**：`@tauri-apps/api/core`（`invoke`）、`@/utils/messageStore`（`addMessage`）、`@/utils/logger`（`logError`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `AttendanceGame` | attendanceService.ts:15 | `"arknights" \| "endfield"` |
| `resolveAttendanceGame(accounts, roleId)` | attendanceService.ts:18 | 按账户 `game` 字段判定（缺失按终末地，与后端默认一致） |
| `fetchAttendanceRaw(roleId, game)` | attendanceService.ts:29 | 分流 `get_arknights_attendance` / `get_attendance`，返回**原始响应**交给 `parseAttendanceData` 归一 |
| `performAttendanceSignIn(roleId, game)` | attendanceService.ts:38 | 分流 `do_arknights_attendance` / `do_attendance`；返回 `{ alreadySigned, raw }`。明日方舟看 `data.alreadySigned` 或顶层 `code === 10001`；终末地看 `code === 10001` |
| `RoleAttendanceState` | attendanceService.ts:22 | `{ roleId, game, signed: boolean \| null, error? }` —— 批量弹窗用的单角色状态 |
| `BatchAttendanceItem` | attendanceService.ts:30 | 后端 `do_batch_attendance` 的单条结果：`{ roleId, ok, alreadySigned, error }` |
| `fetchAttendanceStates(accounts, roleIds)` | attendanceService.ts:81 | **并发**查多个角色今日是否已签到（复用 `fetchAttendanceRaw` + `parseAttendanceData`），单条失败置 `signed: null` 并带 `error` |
| `performBatchAttendance(roleIds)` | attendanceService.ts:120 | 调 `do_batch_attendance`，一次 IPC 完成批量签到；兼容 camelCase/snake_case 返回 |
| `signInWithFeedback(roleId, game, t, onSuccess?)` | attendanceService.ts:140 | 签到 + 提示：成功/幂等发 info 消息（`attendance_already_signed` / `attendance_sign_success`），失败发 urgent（`attendance_sign_failed`）并返回 `false`；成功后执行 `onSuccess` 回调（通常用于刷新数据） |

**备注**：无 `listen`。`invoke` 命令：`get_attendance`、`get_arknights_attendance`、`do_attendance`、`do_arknights_attendance`。
## `src/utils/attendanceHelpers.ts`
**职责**：**《明日方舟》签到数据的判定与下标解析**。终末地的签到响应直接给 `hasToday`，明日方舟没有这个字段，只能自己推。
**导出**：`claimableIndex(calendar)`、`lastDoneIndex(calendar)`、`detectSignedToday(calendar, data)`、`resolveSlotIndices(calendar, data)`。
**主要依赖**：无运行时依赖（纯函数）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `claimableIndex(calendar)` | attendanceHelpers.ts:43 | 第一个 `available && !done` 的下标（无可领格返回 `-1`） |
| `lastDoneIndex(calendar)` | attendanceHelpers.ts:49 | 最后一个 `done` 的下标 |
| `localDayKey(tsSeconds)`（私有） | attendanceHelpers.ts:58 | 时间戳（秒）→ 本地自然日 `YYYY-MM-DD` |
| `hasRecordToday(data)`（私有） | attendanceHelpers.ts:67 | `records[].ts` 是否有落在 `currentTs` 当天的流水 |
| `detectSignedToday(calendar, data)` | attendanceHelpers.ts:84 | **① 后端 `hasToday` 优先**（当前版本总是给）；② 否则「有可领格 ⇒ 未签」；③ 日历为空时退回看 `records`；④ 都无结论**保守返回 `true`（已签）** |
| `resolveSlotIndices(calendar, data)` | attendanceHelpers.ts:110 | 今日/明日奖励下标：优先用后端 `todayIndex`/`tomorrowIndex`，缺失时按「可领格 → 最后一个已领格」推；返回 `{ todayIndex, tomorrowIndex }` |

**备注**：
- ⚠️ **`calendar` 是「累计 30 格领取轨道」，不是日期网格**（2026-11-11 抓包确认：11 号、签到前，只有**下标 1** 是 `available:true`）。所以「今天几号 - 1」当下标是**错的** —— 11 号会去读下标 10，而那是本月第 11 次签到的奖励、`done` 恒为 `false`，于是**永远判成未签到**。早期版本就犯了这个错，现已被 `attendance_signed_today_uses_claimable_slot_not_day_of_month` 回归测试锁住。
- 正确判据：**存在 `available && !done` 的格子 ⇔ 今天还能领 ⇔ 今天没签**。
- 保守返回 `true` 的理由：判成未签会让用户点出「故障感」的重复签到提示；判成已签最多少显示一次可领奖励。
- 后端已把 `hasToday`/`todayIndex`/`tomorrowIndex` 算好下发，本文件的两个判定函数主要是**老后端响应的兜底**，语义与后端 `ArknightsAttendance::signed_today` 保持一致。

## `src/utils/diagnostics.ts`
**职责**：诊断导出与崩溃报告 IPC 封装（共 75 行）。收集内存与持久化日志（对 `data` 做循环引用/Error 安全序列化），调用 `export_diagnostics` 生成 zip，并提供文件定位、日志目录打开与崩溃报告确认。

**导出**：`BackendCrashReport`、`exportDiagnostics`、`revealDiagnostics`、`openLogDirectory`、`getPendingCrashReports`、`acknowledgeCrashReports`。私有：`sanitizeLogData`。

**主要依赖**：`@tauri-apps/api/core`（`invoke`）、`@tauri-apps/plugin-opener`（`revealItemInDir`）、`./logger`。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `exportDiagnostics(context?)` | :17 | 合并 `logger.getPersistedLogs()` 与 `logger.getLogs()`（按时间戳/级别/模块/消息去重排序），`invoke("export_diagnostics", { frontendLogs, context })`；返回 zip 路径 |
| `sanitizeLogData(value)`（私有） | :37 | Error → `{name,message,stack}`；JSON 往返去除不可序列化/循环引用，失败回退 `String(value)` |
| `revealDiagnostics(path)` | :57 | `revealItemInDir(path)` 在文件管理器中定位 zip |
| `openLogDirectory()` | :62 | `invoke("get_log_dir")` 后 `revealItemInDir(dir)` |
| `getPendingCrashReports()` | :67 | `invoke("get_pending_crash_reports")` → `BackendCrashReport[]` |
| `acknowledgeCrashReports(paths)` | :71 | `invoke("ack_crash_reports", { paths })`；空数组直接返回 |

**备注**：导出 zip 由后端 `utils/diagnostics.rs` 组装，包含 `manifest.json`、`frontend-logs.json`、`backend-logs.txt`、`logs/app-*.log`、`logs/startup.log`、`crashes/crash-*.log`，不包含 `app_config.json`。调用方：`CrashReportHost`/`GlobalErrorFallback`/开发者页导出按钮/启动 Splash 失败面板（动态导入）。

## `src/utils/gachaIntervals.ts`
**职责**：统一计算角色/武器寻访中每个六星事件的间隔；各卡池独立计数，供统计卡片、六星间隔折线图、累计图与保底图共用。

**导出**：`GachaSixStarInterval`、`calculateGachaSixStarIntervals`。

| 符号 | 说明 |
| --- | --- |
| `GachaSixStarInterval` | 六星事件记录，包含原始记录、卡池 id/名称、池内六星序号、间隔抽数与是否来自赠送抽 |
| `calculateGachaSixStarIntervals` | 按 `gachaTs` 升序处理 draw 记录；普通抽计数；赠送抽若无六星则不计，若出六星则以此前普通抽及本次连续赠送组截至该六星的抽数构成一个事件间隔，并重置该池计数 |

**备注**：计数器以 `poolId` 独立维护。第一条可用记录作为卡池起点；若本地历史不完整，首个间隔不代表卡池完整历史。间隔值包含六星所在的那一抽。

## `src/utils/gachaPulls.ts`
**职责**：把抽卡记录切成「一次寻访」（单抽 / 连抽），汇总趣味统计（十连 N 红、十连公招、单抽出红），并计算**运气指数**。供抽卡页的 `GachaFunStats` 使用。

**导出**：`GACHA_PULL_GAP_MS`、`MAX_RED_TIER`、`GachaPullGroup`、`GachaPullFunStats`、`GachaLuckIndex`、`groupGachaPulls`、`calculateGachaPullFunStats`、`calculateGachaLuckIndex`、`luckGradeOf`。私有：`numericTime`、`numericSeq`、`comparePulls`、`belongsToSamePull`、`makeGroup`。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `GACHA_PULL_GAP_MS` | gachaPulls.ts:16 | 判定「同一次寻访」的时间窗，**1500 毫秒**。相邻两抽间隔 < 该值即并入同一组，否则断开 |
| `MAX_RED_TIER` | gachaPulls.ts:19 | 红色档位上限 `10`（十红）。`multiSix` 数组长度为其 +1，即下标 0..10 |
| `GachaPullGroup` | gachaPulls.ts:22 | 一次寻访：`records`、`poolId`、`poolName`、`startTs`/`endTs`、`sixCount`/`fiveCount`/`fourCount`、`isSingle` |
| `GachaPullFunStats` | gachaPulls.ts:42 | 汇总结果：`totalDraws`、`singleCount`、`multiCount`、`singleSix`、`multiSix: number[]`、`publicRecruit`、`maxMultiSix`、`maxGroupSize`、`groups` |
| `GachaLuckBonus` | gachaPulls.ts:68 | 小概率事件加分：`redTiers: {tier,count,weight}[]`、`earlySixStars: {gap,weight}[]`、`totalWeight`、`bonusPoints` |
| `GachaLuckIndex` | gachaPulls.ts:86 | 运气指数结果：`index`、`grade`、`confidence`、`raw`（未乘置信度）、`z`（综合 z 分数）、`sixCount`/`expectedSix`、`fiveCount`/`expectedFive`、`sixExpectation`、`fiveExpectation`、`bonus` |
| `comparePulls`（私有） | gachaPulls.ts:112 | 时间正序；同一时间戳再按 `pos`（仅《明日方舟》）→ `seqId` 数字部分 → 字符串比较兜底 |
| `belongsToSamePull`（私有） | gachaPulls.ts:131 | **同池**且时间差 < `GACHA_PULL_GAP_MS`。跨池一律断开，避免把两个卡池的红数加在一起 |
| `groupGachaPulls` | gachaPulls.ts:188 | 过滤 `kind === "draw"` → 按时间正序 → 依时间窗切组。**不要求每组正好 10 抽** |
| `calculateGachaPullFunStats` | gachaPulls.ts:221 | 逐组累计：单抽且出 6★ → `singleSix`；连抽 → `multiSix[min(sixCount,10)]`、`maxMultiSix`；连抽且 **5★ 与 6★ 都为 0** → `publicRecruit` |
| `LUCK_SPAN` / `LUCK_SOFTNESS` / `LUCK_WEIGHT_SIX` / `LUCK_WEIGHT_FIVE`（私有） | gachaPulls.ts:330 起 | 100（指数最大偏移）/ 2.5（tanh 软化尺度）/ 1 / 0.45（六星、五星权重） |
| `LUCK_BONUS_SCALE` / `LUCK_BONUS_CAP` / `LUCK_BONUS_PULL_BASELINE` / `LUCK_RED_TIER_EXPONENT` / `LUCK_EARLY_EXPONENT` / `LUCK_CONFIDENCE_PULLS`（私有） | gachaPulls.ts:352 起 | 2（权重→分）/ 40（bonus 软上限）/ 300（归一基准）/ 1.6 / 1.8 / 10 |
| `redTierWeight` / `earlySixWeight`（私有） | gachaPulls.ts:385 / :396 | 凸权重函数，见下 |
| `calculateGachaLuckBonus` | gachaPulls.ts:410 | 小概率事件加分汇总 |
| `calculateGachaLuckIndex` | gachaPulls.ts:473 | 运气指数主函数，见下方公式 |
| `luckGradeOf` | gachaPulls.ts:565 | 指数 → 评级，分界按实测分位数标定 |

**运气指数公式**（`calculateGachaLuckIndex`）：
- **不看「总抽数 ÷ 六星数」**：那个比值丢掉五星，且对抽数极不敏感 —— 210 抽出 11 个六星和 600 抽出 11 个在它眼里只差一个除法，前者远超期望、后者略低。根本问题是它给不出「这算不算运气好」的判据。
- **主分：二项检验的 z 分数**。每抽是否为六星是独立伯努利事件，`p = 1/E6`。
  ```
  z6 = (k - np) / √(np(1-p))            // k 为实际六星数
  z5 = (五星实际 - np5) / √(np5(1-p5))
  z  = (w6·z6 + w5·z5) / √(w6² + w5²)    // w6=1, w5=0.45
  ```
  z=+2 表示「好到只该有 2.3% 的人碰得上」，**与抽数无关可直接比较**，这是它优于比值法的关键。
- **tanh 软压缩**：`100 + 100·tanh(z/2.5)`。z 小时近似线性，大 |z| 处平滑饱和 —— 极端样本之间不必再分高下，差别交给 bonus 体现。
- **小概率事件加分**（`calculateGachaLuckBonus`，独立于主分叠加）：
  ```
  十连 N 红：  w = (N-1)^1.6              （N ≥ 2）
  少抽数出红：  w = (1 - gap/E6)^1.8       （gap < E6 才算）
  bonus = 40 × tanh(归一权重 × 2 / 40)
  ```
  - ⚠️ **两个权重都必须是凸函数（指数 > 1），不能用一次函数**：出双红与出五红不是线性关系 —— 双红在大样本里几乎人人都有，五红是截图发群的级别。凸性让「多一个红」的边际价值随 N 上升（实测双红 1.0 → 十红 33.6，边际增量 1.0 → 5.8）。指数也别调太大（如 3），否则一次十红就能把指数顶满。
  - 少抽数出红用 `1 - gap/E6` 而不是 `1/gap`：后者在 gap=1 时爆炸到 35.5，前者天然落在 (0,1]（1 抽出红 0.95、10 抽 0.55、35 抽 0）。
  - **权重和要归一**：小概率事件按次数累加，抽得多碰到的机会多。用 `n^0.75` 归一（基准 300 抽）—— 用 √n 压不住（1500 抽中位数会到 110），用 n 又太狠（罕见事件本就该随样本缓慢累积）。
  - **极小样本额外衰减**：`min(n,10)/10`。n=1 时归一化反而把权重放大约 128 倍，不加这道闸「1 抽出红」的 raw 会冲到 236。
- **小样本收缩**：`confidence = 1 - e^(-n/10)`，`index = 100 + (raw-100)·confidence`。10 抽保留约 63% 偏差。
- **概率口径**：E6/E5 由调用方按分类给（角色 35.5 / 8.3，武器 25 / 10），**不能共用一个常数** —— 拿角色池期望算武器记录会系统性判成「运气好」。
- **实测分布**（30000 次混合抽数模拟，含 bonus）：p10=57、p25=76、p50=102、p75=132、p90=156、p95=169、p99=189；各抽数档（50~1500）中位数稳定在 100~107。
- **参考案例**（LUCK_BONUS_SCALE = 2）：210 抽 11 红 21 金 → 168「运气非常好」；十连十红 → 188「欧皇」；十连三红 → 184；十连双红 → 172；1 抽出红 → 110（被置信度与样本衰减压住）。
- **评级文案**（`GachaFunStats` 的 `LUCK_GRADE`）：欧皇 legendary ≥189 / 运气非常好 great ≥156 / 略欧 good ≥132 / 正常 normal ≥76 / 有点非 bad ≥57 / 非酋 tragic。**「运气非常好」是第二档，不是最高档** —— 实测 160 上下属于前 10%，比它高的是前 1% 的「欧皇」；别把这一档写成「手气不错」那种听起来只是「还行」的说法。

**备注**：
- **「单抽还是十连」没有接口字段，只能靠时间戳推断**。同一次十连的记录 `gachaTs` 完全一致（终末地实测连毫秒相同；《明日方舟》更直接 —— 同一 `gachaTs` + 不同 `pos`），而两次单抽之间必然隔着动画与结算，间隔远大于 1.5 秒。
- 这条近似会把「同一秒内连点两次单抽」算成一次连抽 —— **需求已明确接受**（同一秒的全算一次十连），不要为「更精确」再加别的判据。
- **十连公招的判定排除了 6★**：出了红就该算「N 红」，不该同时算成公招，所以条件是 `sixCount === 0 && fiveCount === 0`。
- `multiSix` 下标即 6★ 个数，超过 10 按 10 计。抽卡页渲染的是 `slice(2, MAX_RED_TIER + 1)`，即十连双红..十连十红。
- 记录不可解析时间戳（`Number(gachaTs)` 非有限值）时不会并入任何组，`startTs` 兜底为 0；正常数据不会出现。
- 纯函数，无 IPC、无事件、无持久化。

## `src/utils/todoDefaults.ts`
**职责**：全局「To-Do 卡片」默认值的读写（配置键 `todo_defaults`）。
**导出**：`getTodoDefaults()`、`setTodoDefaults(patch)`。
**主要依赖**：`@/utils/configService`、`@/utils/logger`、`@/types/todo`（`DEFAULT_TODO_DEFAULTS`）。

**备注**：`getTodoDefaults` 读取失败回退内置默认；`setTodoDefaults` 为读-改-写合并保存。配置键：`todo_defaults`。

## `src/utils/todoTemplateService.ts`
**职责**：根据 To-Do 模板和全局默认值创建新列表。
**导出**：`createTodoListFromTemplate(templateId, translate)`。

## `src/utils/todoImportExport.ts`
**职责**：To-Do 列表的 Markdown / JSON 导入导出。
**导出**：`listToMarkdown(list)`、`parseMarkdownList(markdown)`、`listToJson(list)`、`parseJsonList(json)`、类型 `ParsedMarkdownList`。

| 符号 | 说明 |
| --- | --- |
| `listToMarkdown` | 输出 `# 标题`、描述与 `- [ ] 内容 !2 @YYYY-MM-DD #tag`；子事项缩进两格 `- [ ]`，备注以 `  > ` 前缀 |
| `parseMarkdownList` | 解析标题/描述/`- [x]` 事项，复用与 `cards/todo/quick-add.ts` 相同的 `!/@/#` 语法 |
| `listToJson` / `parseJsonList` | 完整字段 JSON 往返；`parseJsonList` 对缺省字段做规范化，解析失败返回 `null` |

**备注**：无 IPC、无事件；纯字符串处理，供 `pages/todo.tsx` 的导入导出按钮调用。

## `src/utils/safeArea.ts`
**职责**：把系统栏 inset（状态栏 / 手势条 / 刘海）写入根元素的 CSS 变量，让移动端布局能真正让开被系统 UI 覆盖的区域。
**导出**：`syncSafeAreaInsets(): Promise<void>`（唯一导出）。
**主要依赖**：`@tauri-apps/api/core` 的 `invoke`、`@/utils/platform` 的 `isAndroidApp`。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `VARIABLE_NAMES` | safeArea.ts:22 | CSS 变量名映射：`top → --safe-area-top`、`bottom → --safe-area-bottom`、`left → --safe-area-left`、`right → --safe-area-right`（与 globals.css 同名） |
| `SafeAreaInsets`（接口） | safeArea.ts:31 | `{ top, bottom, left, right }`，单位 **CSS px** |
| `applyInsets` | safeArea.ts:42 | 把 inset 写入 `document.documentElement` 的行内样式。**只写大于 0 的值** —— 平台报 0 时保留 globals.css 里 `env(...)` 的默认值，于是 iOS/桌面完全不受这条链路影响 |
| `syncSafeAreaInsets` | safeArea.ts:65 | 对外入口。仅在 Android 上发请求（`isAndroidApp()` 门控）：其它平台的 `env()` 本来就是对的，多一次 IPC 只是浪费。调用 `plugin:safe-area\|get_safe_area_insets`（**Tauri v2 插件命令必须带 `plugin:<name>\|` 前缀**） |

**为什么不能只靠 `env(safe-area-inset-*)`**：那是 web 标准做法，在 iOS Safari 与桌面浏览器上都工作正常。**但 Android 上它恒为 0**：Android 15（API 35）起 targetSdk ≥ 35 的应用被强制 edge-to-edge —— WebView 排在状态栏/手势条**之下**，而 wry 的 Android WebView 从不把 inset 告诉页面（wry 0.57 无任何 safe-area 通路，`WryActivity` 也不调用 `setDecorFitsSystemWindows(false)`）。结果是 `env(safe-area-inset-top)` 求值为 `0px`，**而状态栏就明明白白压在页面上**（实测 Pixel 7 模拟器：状态栏 28.19 CSS px，`env()` 报 0）。JS 侧同样拿不到（`screen.height` / `innerHeight` / `visualViewport` 在 edge-to-edge 下都是全屏值 —— 视口就是全屏，inset 属于系统 UI 而非视口）。

**调用点**：`src/main.tsx` 的启动序列（`applyWindowEffectsSupport()` 之后、React 挂载之前）—— 必须赶在首屏渲染前完成，否则顶栏会先闪一下被状态栏压住的样子。

**备注**：失败时静默降级 —— 保留 `env()` 的默认值，也就是「状态栏可能压住顶栏」这个既有状态，而不是让整个应用起不来。

---

## `src/utils/platform.ts`
**职责**：同步判断当前 WebView/浏览器运行平台，供平台能力受限的 UI 做一致性门控；并把「窗口是否有原生磨砂」「窗口圆角由谁负责」写进根元素供样式层分流。
**导出**：`isWindowsPlatform(): boolean`、`isMacPlatform(): boolean`、`isAndroidApp(): boolean`、`isIosApp(): boolean`、`isMobileApp(): boolean`、`isDesktopApp(): boolean`、`isNarrowLayout(): boolean`、`isTouchPrimaryDevice(): boolean`、`supportsHover(): boolean`、`supportsNativeWindowEffects(): boolean`、`needsSelfDrawnWindowRadius(): boolean`、`applyWindowEffectsSupport(): void`、`applyNarrowLayoutMode(): void`。
**主要依赖**：浏览器 `navigator.platform` / `navigator.userAgent` / `navigator.userAgentData`、`window.matchMedia`、`document.documentElement`。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `isWindowsPlatform` | platform.ts:1 | 通过 `navigator.platform`（`Win*`）或 UA（`Windows`）判断 Windows；navigator 不存在时返回 `false` |
| `isMacPlatform` | platform.ts:8 | 通过 `navigator.platform`（`Mac*`）或 UA（`Mac OS X` / `Macintosh`）判断 macOS |
| `isAndroidApp` | platform.ts:21 | UA 含 `Android`（Tauri Android 系统 WebView 必然命中，桌面 WebView2/WebKitGTK 不含）或 `navigator.userAgentData.platform` 为 Android；`isWindowsPlatform` 在 Android 上恒 false，因此启动器门控自动生效 |
| `isIosApp` | platform.ts:31 | UA 含 `iphone|ipad|ipod`（预留，Tauri iOS 同按移动端处理） |
| `isMobileApp` | platform.ts:40 | `isAndroidApp() \|\| isIosApp()`；Android/iOS 移动端门控的统一入口（托盘、更新器、窗口控制、取色器等全部按它隐藏） |
| `isDesktopApp` | platform.ts:45 | `!isMobileApp()` |
| `isNarrowLayout` | platform.ts:65 | **窄屏模式（底部导航栏那一套版式）的唯一判据：只看操作系统，不看视口宽度**。当前实现为 `isAndroidApp()`。历史上这里走的是 `useIsBelowSm()`（`max-width: 639px`）与 Tailwind `lg:` 断点，于是「把桌面窗口拖窄」也会切进窄屏版式 —— 侧栏与桌面标题栏一起消失，而窄屏顶栏按设计不带窗口控制按钮，窗口既不能拖也关不掉。桌面端窗口再窄都是「画布变小」而不是「设备变了」，一律保持桌面版式。iOS 暂返回 `false`（未出包），将来并入即可 |
| `isTouchPrimaryDevice` | platform.ts:59 | `(pointer: coarse)` **与** `(hover: none)` **同时**成立才算触屏主设备。两个条件同时用是刻意的：桌面浏览器接了外接触屏屏也会命中 `hover: none`，但桌面端主交互仍是鼠标；只问 `pointer: coarse` 会把触屏笔记本误判成手机。用它把「只有悬停才出现」的控件（编辑/删除/更多）在手机上改成常驻或点击触发 |
| `supportsHover` | platform.ts:77 | `(hover: hover)`——设备**能不能**稳定停在元素上并触发 hover。与 `isTouchPrimaryDevice` 互补：这个问的是能力，用于决定 tooltip / hover 浮出这类交互是否值得启用 |
| `isTauriWindow`（私有） | platform.ts:91 | 读 `window.__TAURI_INTERNALS__`（Tauri v2 在每个 webview 注入）判断是否真在 Tauri 窗口内，不引入 `@tauri-apps/api`，保持本模块零依赖 |
| `supportsNativeWindowEffects` | platform.ts:108 | Tauri 窗口内且为 Windows 或 macOS 才算有原生窗口磨砂。依据是 Tauri 的 `vibrancy::set_window_effects` 只按 `#[cfg(windows)]` / `#[cfg(target_os = "macos")]` 分发，Linux（WebKitGTK）分支什么都不做；直接用浏览器打开 dev server 时同样按无磨砂处理 |
| `needsSelfDrawnWindowRadius` | platform.ts:124 | Tauri 窗口内、且**非移动端**、非 Windows 也非 macOS（即 Linux）时为 `true`：这类无边框窗口没有系统圆角，需前端自己裁。移动端（Android/iOS）是系统全屏窗口，排除在 clip-path 兜底之外 |
| `applyWindowEffectsSupport` | platform.ts:163 | 写 `<html data-window-effects="native\|fallback">` 与 `<html data-window-radius="native\|self">`，并顺带调用 `applyNarrowLayoutMode()`；必须在首屏渲染前调用（`main.tsx` 在 `setStartupPhase(12)` 之后、读配置之前调用，`tray-panel.tsx` 在挂载 React 前调用），否则会先闪一帧透明背景/直角窗口 |
| `applyNarrowLayoutMode` | platform.ts:188 | 写 `<html data-narrow-layout="on\|off">`（值来自 `isNarrowLayout()`）。`globals.css` 的 `narrow:` / `wide:` 变体只读这个属性，因此**骨架层（侧边栏 / 标题栏 / 底部导航 / 窄屏顶栏 / FAB 贴底偏移）的切换与窗口宽度完全解耦**。写在 `html` 而不是某个容器上：弹窗、抽屉、FAB 都 portal 到 `body`，不在布局 DOM 树里。`index.html` 的启动内联脚本会先写一次同值属性（先于样式表首帧），避免闪一帧桌面版式 |

**备注**：`isWindowsPlatform` 用于限定 Windows 原生屏幕取色器和游戏启动器；`isMobileApp` 用于 Android/iOS 适配（后端命令层面也有对应 stub，见 `docs/development.md` §2.1 的差异表）；`applyWindowEffectsSupport` 供 `globals.css` 分流两条样式——`data-window-effects="fallback"` 时给 `body` 铺不透明的 `--background`，让 `.dashboard-background` 的主题渐变在没有系统 Acrylic 的平台上真正渲染出来；`data-window-radius="self"` 时用 `clip-path: inset(0 round 12px)` 把整个窗口裁圆（Windows 交 DWM、macOS 交系统，只有 Linux 需要）。不依赖 IPC、配置或第三方库。

**为什么新增 `isTouchPrimaryDevice` / `supportsHover`**：Tailwind v4 的 `hover:` 变体被包在 `@media (hover: hover)` 里（见 `tailwindcss/dist/lib.js` 的 `static("hover", …)`），因此在触屏设备上 `group-hover:opacity-100` **完全不生效** —— 那些「悬停才出现」的按钮在手机上不是「不好看」，而是**永远点不到**。这两个函数把「设备能不能悬停」变成可查询的事实，让组件在渲染期就能改用常驻 / 点击驱动的形态，而不是靠 CSS 补救。

**为什么窄屏模式只认操作系统**：窄屏版式是为 Android 手写的（全屏、贴底导航、安全区、拇指可达），桌面窗口缩窄只是画布变小。按视口宽度判定的直接后果是**窗口被锁死**：桌面窗口一旦窄于 `lg`，桌面标题栏被 `hidden lg:block` 藏掉，换上不带 drag region、不带窗口按钮的 `MobileTopBar`，用户既拖不动也关不掉窗口，只能去任务栏恢复尺寸。所以判据收敛到 `isNarrowLayout()` 一处，CSS 侧对应 `narrow:` / `wide:` 变体（`globals.css` 顶部的 `@custom-variant`，读 `<html data-narrow-layout>`）；`sm:` `md:` `lg:` `xl:` 仍保留给**页面内容自身的密度**（字号、内边距、栅格列数），那类样式跟着画布宽度变是正确的。

## `src/utils/browserViewService.ts`
**职责**：in-app browser 原生子 Webview 的后端导航服务封装。JS 侧 `@tauri-apps/api/webview` 的 `Webview` 类只有生命周期与布局方法（无 back/forward/reload/navigate/url），这些能力由 `src-tauri/src/commands/browser.rs` 以 app command 暴露，本文件统一加类型并把失败显式转成返回值，不抛给 UI 层。
**导出**：`BrowserActionResult`（接口）、`browserGoBack`、`browserGoForward`、`browserReload`、`browserNavigate`、`browserEval`、`browserCurrentUrl`、`BrowserPageLoadPayload`（接口）。
**主要依赖**：`@tauri-apps/api/core`（`invoke`）、`@/utils/logger`。

| 符号 | 说明 |
| --- | --- |
| `BrowserActionResult` | `{ ok: boolean; error?: string }`，后退/前进/刷新/导航的显式结果 |
| `toError` / `run`（私有） | 统一 `invoke` + try/catch + `logger.warn` |
| `browserGoBack(label)` | `invoke("browser_go_back", { webviewLabel })`，等效 `history.back()` |
| `browserGoForward(label)` | `invoke("browser_go_forward", { webviewLabel })` |
| `browserReload(label)` | `invoke("browser_reload", { webviewLabel })` |
| `browserNavigate(label, url)` | `invoke("browser_navigate", { webviewLabel, url })`，就地导航保留实例与历史 |
| `browserEval(label, script)` | `invoke("browser_eval", { webviewLabel, script })`，页面内注入执行一次性脚本（登录态注入） |
| `browserCurrentUrl(label)` | `invoke<string>("browser_current_url", …)`，失败返回 `null` |
| `BrowserPageLoadPayload` | `browser://page-load` 负载 `{ label, url, event: "started" \| "finished" }` |

**备注**：`invoke` 命令 `browser_go_back` / `browser_go_forward` / `browser_reload` / `browser_navigate` / `browser_eval` / `browser_current_url`；`browser://page-load` 事件由后端 `lib.rs` 的 `on_page_load` 发出。调用方仅 `components/in-app-browser.tsx`。

## `src/utils/redact.ts`
**职责**：前端敏感信息遮罩工具。账户详情等界面不应把完整凭据渲染进 DOM —— 任何能读取 DOM 的脚本（被注入的第三方脚本、浏览器扩展）都能直接读到明文。
**导出**：`maskSecret(value: string | null | undefined): string`、`redactText(text: string): string`。私有常量 `SENSITIVE_KEYS`。
**主要依赖**：无（纯字符串处理）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `maskSecret` | redact.ts:22 | 保留首尾各 4 个字符，中间 `***`；长度 ≤ 8 时整体隐藏为 `***`；空值返回 `""` |
| `SENSITIVE_KEYS` | redact.ts:33 | 敏感参数名集合：`cred`、`token`、`u8token`、`u8_token`、`hytoken`、`hy_token`、`sign`、`password`、`passwd`、`secret`、`access_token`、`refresh_token`、`id_token`、`session`、`sessionid`、`code`、`device_token`、`devicetoken`、`phone`、`mobile` |
| `redactText` | redact.ts:58 | 正则匹配 `key=value` / `key: value`（支持引号包裹），命中敏感参数名时用 `maskSecret` 替换值 |

**备注**：
- 调用方：`src/pages/account.tsx`（「凭证过期」弹窗里显示 `token` / `cred` 的掩码，替代明文渲染）。
- 后端对应实现：`src-tauri/src/utils/redact.rs`（日志脱敏）。
- 机密字段的存储与保护见 [`docs/secure_storage.md`](../../../secure_storage.md)。

## `src/utils/appInfoService.ts`
**职责**：读取应用元信息（应用版本 / Tauri 核心版本 / 应用标识符）的容错封装，并对外暴露项目版本代号 `APP_CODENAME`。前三个值来自 Tauri 的 `app` 插件 IPC（`plugin:app|version`、`plugin:app|tauri_version`、`plugin:app|identifier`），命令缺失、ACL 拒绝或返回空串时调用会 reject 或拿到 `""`；调用方把它们和配置读取塞在同一个 `Promise.all` 里时，一次失败会连带整块配置不落地，界面上表现为版本卡片一直停在 `...`（Android 上曾出现）。版本代号不走 IPC，直接来自 `package.json` 的 `codename` 字段（当前为 `wafarin`），CI 按 tag 改写 `version` 时不会覆盖它。
**导出**：`APP_CODENAME`、`getAppVersion()`、`getTauriVersionSafe()`、`getAppIdentifier()`。
**主要依赖**：`@tauri-apps/api/app`（`getVersion`/`getTauriVersion`/`getIdentifier`）、`@/utils/logger`，以及 Vite `define` 注入的 `__APP_VERSION__` / `__APP_CODENAME__` / `__TAURI_CORE_VERSION__` / `__APP_IDENTIFIER__`。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `APP_CODENAME`（export） | appInfoService.ts:18 | 项目版本代号（如 `wafarin`），来自构建期常量 `__APP_CODENAME__`（`package.json` 的 `codename`）；与 CI 注入的版本号解耦 |
| `getAppVersion` | appInfoService.ts:34 | `getVersion()` 去空白后非空即返回；空串或 reject 时退回 `__APP_VERSION__`（`package.json` 的 version，CI 按 git tag 改写），并 `logger.warn` |
| `getTauriVersionSafe` | appInfoService.ts:54 | `getTauriVersion()` 同上；兜底为 `__TAURI_CORE_VERSION__`（`Cargo.lock` 里 `tauri` 包的版本，即真正编进二进制的核心版本） |
| `getAppIdentifier` | appInfoService.ts:74 | `getIdentifier()` 同上；兜底为 `__APP_IDENTIFIER__`（`tauri.conf.json` 的 `identifier`） |
| `normalize`（私有） | appInfoService.ts:29 | 非字符串按空串处理，字符串 `trim()` |
| `BUILD_APP_VERSION` / `BUILD_TAURI_VERSION` / `BUILD_IDENTIFIER`（私有） | appInfoService.ts:21-27 | 构建期常量，读取失败时为 `"unknown"` |

**备注**：三个函数约定**永不 reject、永不返回空串**，调用方可以放心放进 `Promise.all`。常量由 `vite.config.ts` 注入（读 `package.json`、`Cargo.lock`、`src-tauri/tauri.conf.json`，读取失败退化为 `"unknown"`，不让构建失败），类型声明在 `src/vite-env.d.ts`。调用方：`src/pages/settings.tsx`（关于卡的版本代号徽标、版本四宫格与 identifier）、`src/components/me-page.tsx`（页脚版本号 + 代号）、`src/utils/updateService.ts`（更新检查比较本地版本，原先直接 `import("@tauri-apps/api/app").getVersion()`，失败会让整条更新链路报错）。无新增 IPC 命令。

## `src/utils/feedService.ts`
**职责**：森空岛首页媒体推送（推荐流）的前端封装。

- **读**：`get_skland_feed` / `get_skland_video_feed` / `get_skland_feed_item` /
  `get_skland_feed_comments` / `get_skland_feed_games` / **`get_skland_follow_feed` /
  `get_skland_relations`（关注流 + 关注/粉丝用户列表）** / `get_skland_user_center` /
  `get_skland_user_items` / `get_skland_search_hot` / `get_skland_search_suggestions` /
  `search_skland_feed` / `get_skland_unread_count` / `get_skland_unread_latest` /
  `get_skland_notification_activities` / `get_skland_collected_items` /
  `get_skland_user_volumes` / `get_skland_volume_info` / `get_skland_volume_items`；
- **写**：`like_skland_feed_item` / `collect_skland_feed_item` / `follow_skland_user` /
  `submit_skland_feed_comment` / `collect_skland_volume`。

端点与字段见 [docs/feed_api.md](../../../docs/feed_api.md)（§11 第二批、§12 第三批抓包、
**§14 关注流 / 关注列表**）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `FeedSort` | feedService.ts:48 | `"recommend"` \| `"hot"`（`hot` 未在抓包中验证，按官方取值约定实现） |
| `SEARCH_ALL_GAMES` | feedService.ts:51 | **999** —— 搜索热词的「全部游戏」。⚠️ 推荐流的「全部」是 `0`，两者不能混用 |
| `COLLECTION_PAGE_SIZE` | feedService.ts:60 | **10** —— `action/list`（我的收藏）每页条数。该系列上限不统一，取小不报错 |
| `newSessionId()` | feedService.ts:72 | 生成「会话」ID（`crypto.randomUUID()`，老内核走 `Math.random` 兜底）。**推荐流 / 评论 / 搜索共用同一套语义：刷新换新、翻页复用**；视频连播的参数名是 `listId`（驼峰），后端已分别拼好 |
| `fetchSklandFeed(options)` | feedService.ts:108 | → `FeedPage \| null`。`pageToken` 首屏不传；`listId` **刷新时传 `undefined`（后端新生成）、翻页时必须复用** |
| `fetchSklandVideoFeed(options)` | feedService.ts:155 | → `FeedPage \| null`。**视频连播流**：`startId` 传**队尾那条的 `item.id`**（首屏不传），`listId` 是连播会话 |
| `fetchSklandFeedItem(userId, itemId)` | feedService.ts:173 | → `FeedItemDetail \| null`（正文 + 热评）。消息中心的 `skland://detail?id=` 也用它换完整条目 |
| `fetchSklandFeedComments(options)` | feedService.ts:208 | → `FeedCommentPage \| null`；`listId` 同一详情页内翻页复用 |
| `fetchSklandFeedGames(userId)` | feedService.ts:231 | → `FeedGameEntry[]`（失败返回 `[]`） |
| `fetchSklandUserCenter(userId, uid)` | feedService.ts:254 | → `FeedUserCenter \| null`（**作者主页**）。`uid` 是社区用户 ID，不是 `imUid`；空串直接返回 `null` 不发请求 |
| `fetchSklandUserItems(options)` | feedService.ts:323 | → `FeedPage \| null`（作者作品，`pageToken` 是不透明字符串） |
| `FOLLOW_FEED_PAGE_SIZE` | feedService.ts:356 | **10** —— 关注流（`/api/v2/feed/index`）每页条数。⚠️ 上限就是 10，传 11 服务端回 `code=10001` |
| `fetchSklandFollowFeed(userId, pageToken, pageSize)` | feedService.ts:373 | → `FeedPage \| null`（**关注流**）。⚠️ 与推荐流是**不同端点**：只有 `pageSize` / `pageToken`，**没有** `gameId` / `cateId` / `sortType` / `list_id`。响应与推荐流逐字段同构 |
| `FeedRelationKind` | feedService.ts:397 | `"follow"` \| `"fan"` \| `"mutual"` → 服务端 kind 码 1 / 2 / 3 |
| `RELATION_PAGE_SIZE` | feedService.ts:400 | **10** —— 关系列表（`/api/v1/relation/list`）每页条数。⚠️ 上限 10，传 20 → `code=10001` |
| `fetchSklandRelations(userId, kind, pageToken, pageSize)` | feedService.ts:414 | → `FeedRelationPage \| null`（**关注 / 粉丝用户列表**）。⚠️ `pageToken` 是 base64 串，原样回传；服务端的主体是**社区用户 id**，后端已自行处理 |
| `fetchSklandSearchHot(userId, gameId?)` | feedService.ts:307 | → `FeedHotKeyword[]`（失败 `[]`）。`gameId` 缺省 `SEARCH_ALL_GAMES` |
| `fetchSklandSearchSuggestions(userId, keyword)` | feedService.ts:323 | → `string[]`。空关键词直接返回 `[]` 不发请求 |
| `searchSklandFeed(options)` | feedService.ts:355 | → `FeedSearchPage \| null`。空关键词返回 `null` |
| `setSklandFeedLike(userId, itemId, on)` | feedService.ts:401 | **写**，**显式定向**（非 toggle）→ `boolean`（失败 `false`） |
| `setSklandFeedCollect(userId, itemId, on)` | feedService.ts:425 | **写**，显式定向 → `boolean`。body `{action:21}` = 收藏**内容** |
| `setSklandUserFollow(userId, targetUserId, on)` | feedService.ts:448 | **写**，关注/取关（`relation/change`，`kind=1`/`2`）→ `boolean` |
| `submitSklandFeedComment(userId, itemId, text)` | feedService.ts:472 | **写** → `FeedComment \| null` |
| `fetchSklandUnreadCount(userId)` | feedService.ts:503 | → `FeedUnreadCount \| null`。**未读计数**（首页铃铛角标用 `total_count()`） |
| `fetchSklandUnreadLatest(userId)` | feedService.ts:521 | → `FeedUnreadCount \| null`。与 `count` 同构但多带 `latestMessage`，消息中心用它 |
| `FetchNotificationActivityOptions` / `fetchSklandNotificationActivities(options)` | feedService.ts:535 / 548 | → `FeedNotificationActivityPage \| null`。`gameId` 缺省**不传该参数**（= 全部）；`pageSize` 上限 20 |
| `fetchSklandCollectedItems(userId, pageToken, pageSize)` | feedService.ts:580 | → `FeedPage \| null`。**我的收藏**（`action/list?action=21`），与 `rec/index` 同构 |
| `VOLUME_PAGE_SIZE` | feedService.ts:599 | **20** —— `item/volume/*` 每页条数（服务端上限） |
| `fetchSklandUserVolumes(options)` | feedService.ts:604 | → `FeedVolumePage \| null`。作者的**合集列表** |
| `fetchSklandVolumeInfo(userId, volumeId)` | feedService.ts:627 | → `FeedVolumeDetail \| null`。**无 list/pageToken 包装** |
| `fetchSklandVolumeItems(userId, volumeId, pageToken, pageSize)` | feedService.ts:646 | → `FeedPage \| null`。合集内条目，与 `rec/index` 同构 |
| `setSklandVolumeCollect(userId, volumeId, on)` | feedService.ts:676 | **写**，显式定向 → `boolean`。body `{action:41}` = 收藏**合集**（⚠️ 与内容的 `21` 不同） |

**备注**：

- 失败约定：列表类返回 `null`，让调用方能区分「加载失败」与「到底了（`hasMore=false`）」；
  纯列表返回 `[]`；写操作返回 `false`。统一 `logError(..., "FeedService")`。
- ⚠️ **写操作是「显式定向」，不是 toggle**：`F:\catch1` 抓包（seq 180/182/183/185）
  证明点赞与收藏**各有独立的正向与取消端点**。调用方传「操作完成后的目标状态」`on`，
  后端据此选端点 —— 旧的 toggle 语义在「请求失败后重试」时会翻错方向。
- 写操作产生真实副作用（点赞、收藏、关注、公开发言），只能由用户点击触发；
  不得在加载、滚动、自动刷新时调用。
- 类型定义在 `src/types/feed.ts`（`FeedPage` / `FeedItem` / `FeedItemRts` / `FeedDocument` /
  `FeedUserCenter` / `FeedUserRts` / **`FeedRelationPage` / `FeedRelationEntry` /
  `FeedRelationUserRts` / `FeedRelationIm`** / `FeedSearchPage` / `FeedHotKeyword` / `toCount` /
  `feedThumbnailUrl` / `documentParagraphs` 等）。
- 2026-12 新增的类型与工具（同在 `src/types/feed.ts`）：
  - `FeedRelationPage` / `FeedRelationEntry` / `FeedRelationUserRts` / `FeedRelationIm` ——
    **关注 / 粉丝用户列表**的类型。⚠️ `FeedRelationUserRts` **只有 `follow` / `fans`
    两个键**（字符串数字），与 `FeedUserRts`（7 个键）**不是同一个结构** ——
    套用会静默拿到 0。`FeedRelationEntry.user` 与内容列表里的 `FeedUser`
    **完全同构**，可直接复用。
- 2026-12 新增的类型与工具（同在 `src/types/feed.ts`）：
  - `unreadTotalCount(count)` —— **未读角标的唯一正确来源**。⚠️ 不要用
    `FeedUnreadCount.total`：那个字段只统计互动（赞/收藏/回复/粉丝/@），
    系统消息、创作消息、活动、资讯一条都不算，新账号于是「有未读但角标不亮」。
    这里改成「互动 5 项之和 + 带 `hasMore` 的分组个数」。见 `docs/feed_api.md` §13.1。
  - `FeedSearchCharacter` / `FeedSearchCharacterCard` / `FeedSearchTagCard` /
    `FeedCharacterKv` —— 把原本 `unknown[]` 的 `head.characterList` / `head.tagList`
    细化了。注意 `characterKv` 是 **1841×546 的宽幅立绘**，不能套 `coverAspect()`。
    `head` 里的字段**随关键词变化**（搜「刻俄柏」时只有 `characterList` 非空），
    前端必须逐个判空。
- 富文本类型与归一化（同在 `src/types/feed.ts`，2026-12 按 263 篇正文 + 114 条评论抓包重写）：
  - `FeedInlineAsset` `{ id, text }` —— `emoji` / `sticker` / `at` 共用的载荷；
    `emoji`/`sticker` 的 `id` 交给 `utils/stickerAssets.ts` 换真图，`text` 只作兜底文案。
  - `FeedInlineLink` `{ link, text }` —— ⚠️ **`text` 是裸字符串**，不是 `{ text }`，
    与另外三种载荷形状不一致，`display_text` / `inlineRun` 都单独开了分支。
  - `FeedInlineElement` —— `kind` 必有，**其余样式键全部可选**（`bold` / `italic` /
    `strikeThrough` / `underline` / `color`）。抓包里共 9 种键组合，唯一保证存在的是
    `kind` + 该 kind 的载荷。旧实现把 `text: { text }` 当必填，遇到纯表情/贴纸行
    直接 `undefined` 崩掉。
  - `FeedText` —— `kind` + `inlineElements?`。
  - `FeedBlock` —— `kind` 可为 `text` / `image` / `horizontalLine`；`align?`、`text?`、
    `image?`、`horizontalLine?` **全部可选**（`horizontalLine` 块的载荷就是 `{"kind":"4"}`，
    没有任何别的字段）。
  - `FeedInlineRun` `{ kind: "text"|"emoji"|"sticker"|"link"|"at"|"rule"|"image", text, assetId?, href?, image?, textKind?, align?, color?, bold?, italic?, strikeThrough?, underline? }`
    —— 渲染层的扁平表示，`feed-rich-text.tsx` 只消费它。`assetId` 仅 `emoji` /
    `sticker` 有（贴纸清单里的资源 id，交给 `stickerAssets.ts` 换成图片）；
    `kind: "rule"` 是 `horizontalLine` **块**在段落流里的占位（空 `text`），
    渲染层见到它画 `<hr>`；`kind: "image"` 是正文**块级插图**；`textKind`
    标出 `heading1` / `heading2`（渲染层据此加粗放大）。
  - `documentRuns(document, images?)` / `commentBodyRuns(comment)` —— 把块/行内元素
    归一成 `FeedInlineRun[][]`（每段一行）。处理 `text` / `image` / `horizontalLine`
    三种块。⚠️ **2026-12-19 起不再跳过 `image` 块**：正文里夹图的长文（活动帖）
    的插图**只**存在于 `image` 块里，跳过 = 「结果公示」整段在正文里消失
    （实测帖 `6104794`）。`images` 参数是 `item.imageList`，只用于补全块内缺失的
    CDN 尺寸档位（块内 `image.infos` 实测为空数组），不决定是否显示图集；
    图片图集由 `viewKind=2` 决定，文字帖图片仍留在正文中。
  - `commentDocument(comment)` —— 把**网页版旧格式**（`format` + `textSlice` /
    `linkSlice` / `atSlice` / `imageListSlice`）解析成统一的 `FeedDocument`。
    ⚠️ 旧格式的行内 `type` 是**字符串**（`"text"` / `"link"` / `"mention"` /
    `"emoji"` / `"sticker"` / `"image"`），不是数字枚举；按数字解析会让整条
    楼中楼渲染成空白。表情在旧格式里只是 `textSlice[].c` 里的「`[爱你]`」占位，
    **无法反推贴纸 id**，只能按文本显示。
  - `commentEntries(page)` —— 把**网页版信封**（`{ meta, subMetas }`）归一成
    App 的平铺结构（`comment` / `user` / `commentRts` / `replyToUser` /
    `subComments`），子回复**递归**归一化。⚠️ 网页版条目**没有** `comment`
    字段，必须用可选链（`entry.comment?.document`），否则读 `undefined` 会抛。
  - `FeedCommentSort` `"hot" | "new"` —— 评论排序。⚠️ 只有这两个值可用，
    其余（`time` / `latest`）服务端 400 `parsing field "sortType"`。
  - `FeedReplyEntry` / `FeedReplyPage` —— 楼中楼回包类型（`meta` / `subMetas`）。
  - `FeedItem.latestEditAtTs?` —— 作者最后一次**改正文**的时间（秒级字符串）。
    ⚠️ 与 `updatedAtTs` **不是一回事**：后者是服务端的任意更新（审核 / 置顶
    也算），官方页面「编辑于」用的是前者。
    `documentParagraphs()` **保留原语义**（纯文本段落，供搜索关键词匹配用，
    见 `feed-collection-view.tsx`），`commentBodyText` 已删除。

## `src/utils/feedAccountService.ts`
**职责**：管理「**Feed 固定账户**」设置（2026-12 接入）——固定森空岛媒体推送使用的账号。
**导出**：常量 `FEED_PINNED_ACCOUNT_KEY`；函数 `getFeedPinnedAccount()`、`setFeedPinnedAccount(userId)`、`resolveFeedAccount(pinnedUserId, candidates)`。
**主要依赖**：`@/utils/configService`（`getConfig` / `setConfig` / `removeConfig`，落到后端 `app_config.json`）。**无 Tauri 命令直调**（走通用的 `get_config` / `set_config`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `FEED_PINNED_ACCOUNT_KEY` | feedAccountService.ts:14 | 配置键 **`feed_pinned_account_id`**。存的是森空岛**社区用户 id**（= 本应用账户列表里的 `SklandAccount.userId`）。空串 = 不固定 |
| `getFeedPinnedAccount()` | feedAccountService.ts:21 | → `Promise<string>`。读失败按「没固定」处理（页面仍可用，只是回到默认账户） |
| `setFeedPinnedAccount(userId)` | feedAccountService.ts:32 | 写配置。传**空串** = 取消固定（走 `removeConfig`） |
| `resolveFeedAccount(pinnedUserId, candidates)` | feedAccountService.ts:52 | 纯函数：固定账户在候选里 → 用它；否则**退回第一个**候选；再否则空串。⚠️ 固定账户被删除时必须退回而不是返回空串 —— 否则页面会显示「还没有森空岛账户」，而用户明明装着一堆可用账户 |

**备注**：
- 调用方：`src/pages/settings.tsx`（设置项 `settings-feed-pinned-account`）与
  `src/pages/media-feed.tsx`（选账户时的优先级解析）。
- 为什么需要它：Feed 页的点赞 / 收藏 / 关注态、关注流、消息中心全是**森空岛账号**
  相关的。多账户用户一旦选错号，点赞会落到别的账号上，而且**没有任何提示**
  （服务端不会告诉你「这条是另一个号点的」）。

## `src/utils/feedWebService.ts`
**职责**：网页版 Feed 扩展的 IPC 封装（版区 / 话题 / 评论写入 / 搜索 / 创作与图片上传）；统一记录错误，读失败返回 `null` 或空数组，写失败返回 `{ok:false,message}`。
**主要依赖**：`@tauri-apps/api/core`、`@/utils/logger`、`@/types/feedWeb`、`@/types/feed`。

| 符号 | 说明 |
|---|---|
| `fetchSklandWebBoards` / `fetchSklandCategoryFeed` / `fetchSklandBoardRecommendFeed` | 版区配置、分区流与推荐分区流（`get_skland_web_recommend_feed`）；分区流支持 `contentCategoryId`（官方分区），缺少 game / category id 时返回 `null` |
| `fetchSklandTag` / `fetchSklandTagFeed` / `fetchSklandHotTags` / `setSklandTagFollow` | 话题详情、话题流、热门话题与显式关注状态写入 |
| `fetchSklandWebComments` / `fetchSklandWebReplies` / `submitSklandWebComment` | 网页评论分页、楼中楼分页与旧版 format/slices 评论提交 |
| `setSklandFeedAttitude` / `setSklandCommentLike` / `pinSklandComment` / `deleteSklandComment` / `setSklandUserBlock` / `deleteSklandItem` | 显式状态写操作；不实现未验证的转发或举报 |
| `searchSklandWeb` / `fetchSklandWebItemSearch` / `fetchSklandWebUserSearch` / `fetchSklandWebTagSearch` | 搜索各分类的类型化入口 |
| `searchSklandMentionUsers` | 评论 @ 提及候选（`search_skland_mention_users` → `/web/v1/user/search`，空关键词走 `/web/v1/user/rec`）；把 `data.list` 归一为 `{id, nickname, avatar}` |
| `uploadSklandImage` / `saveSklandCreation` / `fetchSklandCreationItems` / `fetchSklandCreationCounts` / `fetchSklandCreationDetail` | 上传图片与创作管理 IPC |
| `EMPTY_FEED_DRAFT` / `readLocalDrafts` / `saveLocalDraft` / `deleteLocalDraft` | 本地草稿存储键 `feed_local_drafts_v1`；草稿不会自动上传或发布 |
| `FeedWriteResult` | `{ok:true}` / `{ok:false,message}`，供 UI 显示失败并按需回滚乐观状态 |

前端命令清单见 [ipc_index.md](../ipc_index.md)，网页端协议见 [`docs/feed_api.md` §15](../../feed_api.md)。

## `src/utils/feedViewCache.ts`
**职责**：Feed 瀑布流视图的**有界快照缓存**（2026-12 接入）。内容视图是整窗页面，进入帖子详情后底下的瀑布流会卸载；这里在模块级保存离开前最后一份可见数据，返回时同步恢复首屏、已翻页、筛选状态与滚动位置，避免重新请求和逐张补图。
**导出**：函数 `readFeedViewCache<T>(key)`、`writeFeedViewCache<T>(key, value, weight)`、`deleteFeedViewCache(key)`、`restoreFeedScrollTop(scroller, target)`、`mutateCachedFeedEntries(itemId, mutate)`、`removeCachedFeedEntry(itemId)`。
**主要依赖**：`@/types/feed`（`FeedEntry`）。**无 IPC / 无网络 / 无持久化**。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `MAX_SNAPSHOTS` / `MAX_TOTAL_ENTRIES` / `MAX_ENTRIES_PER_SNAPSHOT` | feedViewCache.ts:25 / 26 / 27 | 内存上限：最多 **6** 份快照、合计 **260** 权重、单份最多 **120**；`TTL_MS` = **10 分钟** |
| `snapshots` / `totalWeight`（私有） | :36 / 37 | `Map` 即 LRU 顺序（最旧在前）；`weight` 为该快照持有的帖子/列表条数（+1 基数），任何视角的写入/读取都会刷新顺序 |
| `readFeedViewCache` | :55 | 命中则移到队尾并返回；超过 TTL 删除并返回 `undefined` |
| `writeFeedViewCache` | :73 | 写入并修剪。⚠️ 单份 `weight > MAX_ENTRIES_PER_SNAPSHOT` 时**整份丢弃**而不是截断 —— 避免列表与分页游标对不上；修剪循环直到份数/总权重达标 |
| `deleteFeedViewCache` | :89 | 显式删除（搜索发起/清空/返回时用） |
| `restoreFeedScrollTop` | :103 | 写回 `scrollTop`，最多补 **2 帧** rAF 重试（仅当 `|scrollTop − target| ≥ 1`），避免卡片高度未测量时被浏览器夹到顶部；`target <= 0` 不动 |
| `mutateCachedFeedEntries` | :124 | 对所有含 `entries` 的快照按 `item.id` 应用详情回写的互动变更（点赞/收藏/表态等），无命中不改 |
| `removeCachedFeedEntry` | :144 | 从所有快照移除已删除帖子，并同步扣减 `totalWeight` / `record.weight` |

**备注**：
- 缓存 key 均带 `userId`：`feed:discovery:boards:<userId>` / `feed:discovery:tag:<userId>:<tagId>` / `feed:profile:<userId>:<authorId>` / `feed:volume:<userId>:<volumeId>` / `feed:collection:<userId>` / `feed:search:<userId>`。
- 各视图只缓存「离开前已加载且加载完成」的数据；恢复后会跳过首屏请求，并按需在后台刷新次要数据（版区 extras / 话题信息）。图片保持由 `imageCacheManager.holdReferenced()` 单独按视图栈深度 `pin`，本缓存只存 JSON 状态。
- 搜索快照在**发起新搜索 / 清空关键词 / 从搜索返回**时主动删除，避免下次打开搜索仍停在旧结果而不是热词页。

## `src/utils/stickerAssets.ts`
**职责**：把富文本里 `emoji` / `sticker` 行内元素的 **id 解析成真实图片地址**（2026-12 接入）。表情/贴纸以前直接画服务端给的 `text`（「干杯」「加油」）当胶囊，现在显示成套 webp 美术资源。
**导出**：类型 `StickerAsset`（`id` / `url` / `title` / `kind: "emoji" | "sticker"`）；函数 `loadStickerCatalog()`、`loadStickerEntries()`、`cachedStickerUrl(id)`、`clearStickerCatalog()`、hook `useStickerImage(id)`。
**主要依赖**：浏览器 `fetch`（清单接口）、`@/hooks/useCachedImage`（真正取图）、`@/utils/logger`（`logDebug` / `logError`）。**无 Tauri 命令直调** —— 但本文件能拿到 id 的前提是**后端 `models/feed.rs` 的 `FeedInlineText` 保留了 `id` 字段**，见下方备注第一条。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `STICKER_CATALOG_URL` | stickerAssets.ts:39 | `https://zonai.skland.com/api/v1/sticker-category/list`。**无参、无鉴权、无请求头** |
| `FAILURE_COOLDOWN_MS` | :48 | 60s。清单在正文/评论里被**每一段**消费，一次断网会导致几十个组件同时重试，冷却期内直接返回已拒绝的 promise |
| `buildEntries`（私有） | :88 | 摊平成带 `title` 与 `kind` 的条目并按 `id` 建地址表。`data.list`（33 个贴纸分类，`kind="sticker"`）与独立的 `data.emoji`（35 个表情，`kind="emoji"`）是**并列**两块，都要并进来；`cdn` 按分类各取各的（实测都是 `https://bbs.hycdn.cn/asset/sticker`，但不假设一致）。拼地址用 **`path`**（内容哈希 `e9bd….webp`）而不是 `id` / `name` |
| `loadStickerEntries` | :113 | 返回带标题 / 类别的完整清单，供详情评论表情选择器分组展示 |
| `loadStickerCatalog` | :113 | 首次 `fetch`，之后走模块级 memo；并发消费方合流到同一个 `inflight` promise，只打一次接口；失败按 `failedAt` 进冷却 |
| `cachedStickerUrl` | :149 | 同步查已加载的清单，返回 `string \| undefined` |
| `clearStickerCatalog` | :155 | 清空清单 + 合流位 + 冷却（调试 / 换网络后手动重试） |
| `useStickerImage` | :169 | `(id?: string) => string`。id → CDN 地址 → `useCachedImage` → **blob URL**；拿不到返回**空串** |

**备注**：
- 🔴 **本链路上游还依赖后端一个字段，排查时别只看这里**（2026-12 踩过）：
  `emoji` / `sticker` 的 `id` 由 Rust 侧 `models/feed.rs` 的 `FeedInlineText`
  透传，而那个结构体一度只有 `text`，serde 把 `id` 静默丢弃 → `inlineRun()` 拿到的
  `el.emoji.id` 是 `undefined` → `assetId` 为空 → `useStickerImage("")` → **所有**
  表情退化成文字胶囊。**症状与「清单拉不到」完全一样**（都走同一个空串兜底），
  但清单接口当时是好的：33 分类 + `emoji`，557 张图、`skland_emoji__Wow_anger`
  等 id 全部命中。排查顺序建议：先确认清单接口 → 再看 `download_image` →
  **最后一定要看 IPC 回来的 JSON 里 `emoji.id` 到底有没有值**，别停在「清单能拉、
  id 能命中」就断定是本文件的问题。
- **接口不需要登录**：裸 `curl`（不带任何请求头）实测 200 / 约 86KB。响应带
  `access-control-allow-origin: *`，且 `tauri.conf.json` 的 `app.security.csp = null`，
  所以 WebView 里可以直接 `fetch`。**不需要**走 Rust 的 `fetch_url` 转发。
- **557 张图，无兜底路径**：33 个分类 + `emoji` 共 557 条 `id`；抓包里出现过的
  37 个 id（`skland_emoji__*`、`cls&skd-1__*`、`ak_doctor__*`、`endfield-*`、
  `paopaotuantuan-*`、`Uppa*`、`Orbipom-*`、`POPUCOM-1`、`ExAstris-01`、
  `StrongholdProtocol_1`、`Uppa_Friends-1`）**全部命中**。
- 🔴 **图片必须走缓存链**：`bbs.hycdn.cn` 要 `Referer` 才放行，裸
  `<img src="https://…">` 在 WebView 里会裂图。本文件只负责「id → CDN 地址」，
  取图交给 `useCachedImage` → `cacheManager` → 后端 `download_image`
  （那里统一加了 `Referer: https://game.skland.com/`）。
- 表情图会落到磁盘缓存的 `misc` 子目录（`subDir: ""` 经
  `resolve_url_subdir` 未命中后兜底），文件名是 `path` 的内容哈希，跨分类不会重名。
- **空串的语义是「显示文字」**：「清单还没拉到」「清单里没有这个 id」「图片下载
  失败」三种情况对渲染层是同一件事 —— 退回 `text` 胶囊。刻意不区分「加载中」和
  「失败」，否则每个表情都要先占一个空位，网速慢时正文里会先出现一排空洞。
- 消费方：`src/components/feed/feed-rich-text.tsx` 的 `StickerRun`。

## `src/utils/textLinks.ts`
**职责**：纯文本里的链接识别 —— 把一段字符串切成「文字 / 链接」交替的片段，并认出森空岛**站内帖子**的网页地址。
**导出**：`splitTextLinks(text): TextLinkSegment[]`、`sklandArticleId(raw): string | null`、`TextLinkSegment`（类型）。
**主要依赖**：无（`URL` 是运行时内置；无 IPC、无网络）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `TextLinkSegment` | textLinks.ts:21 | `{ text: string; href?: string }`；`href` 缺省即纯文本片段 |
| `urlPattern`（私有） | textLinks.ts:40 | ``https?:\/\/[^\s<>"'\u3000-\u303f\uff01-\uff65]+``（实际字符类还排除了反引号、`\u2014`、弯引号 `\u2018-\u201f`、`\u2026`），**每次调用新建**（带 `g` 的正则有 `lastIndex` 状态，模块级共享会互相污染） |
| `TRAILING_PUNCTUATION` / `OPENING`（私有） | textLinks.ts:51 / 80 | 尾部可剥标点集合；括号类按**配对**判断，`…/Foo_(bar)` 结尾的 `)` 属于地址 |
| `trimHrefTail`（私有） | textLinks.ts:94 | 从尾部剥掉句末标点，括号类只在「比另一半多」时才剥 |
| `splitTextLinks` | textLinks.ts:115 | 不产出空片段；无链接时返回单个纯文本片段；`https://` 后无内容不算链接 |
| `SKLAND_HOST`（私有） | textLinks.ts:138 | `(^|\.)skland\.com$`，覆盖裸域 / `www.` / `game.` |
| `sklandArticleId` | textLinks.ts:151 | 协议限 http(s) + 主机匹配 + 路径 `/article`（可带尾斜杠）+ `id` 必须是**纯数字**；任一不满足返回 `null` |

**备注**：
- 🔴 **全角标点必须在正则里排除，不能只在尾部剥**：中文简介常写「详见 https://x.com/a。谢谢」，URL 与句子标点之间**没有空格**，`。` 夹在地址和「谢谢」中间，尾部剥离剥不到，整串会变成一个点开报错的地址。`\u3000-\u303f`、弯引号 `\u2018-\u201f`、`\u2014`、`\u2026`、`\uff01-\uff65` 因此一律当作 URL 的终点。
- 半角 `)` / `]` / `,` / `.` / `!` 则故意先吃进 URL 再剥 —— 正则里直接排除会把 `https://en.wikipedia.org/wiki/Foo_(bar)` 这类合法地址截断。
- `sklandArticleId` 只认 `/article` 路径：`/tag`、`/toolbox` 这些页面没有帖子详情可跳，仍然交给内置浏览器；`id` 非数字时宁可走网页版，也不在应用内弹一个取不到数据的空详情。查询串里的 `utm_*` 等分享参数不影响解析（只取 `id`）。
- 调用方：`src/components/ui/collapsible-text.tsx`（`splitTextLinks` 渲染可点片段）、`src/components/feed/feed-notifications-view.tsx` 的 `parseNotificationLink`（`sklandArticleId` 把帖子网页版映射成 `{ itemId }`）。
- `sklandArticleId` 是**「文本里的站内帖子」唯一的识别器**，三个入口共用：
  简介 / 合集简介（`collapsible-text.tsx`）、消息中心的 `link` 字段、**正文行内
  `link` 元素**（经 `feed-rich-text.tsx` 的 `onOpenLink` 透传）。前两者由各视图把
  `openNotificationLink` 传给 `onOpenLink`；详情视图同理（`FeedDetailView.onOpenLink`）。
  三者最终都收敛到 `pages/media-feed.tsx` 的 `openNotificationLink`，落点一致。
  ⚠️ `collapsible-text.tsx` 的**默认**（不传 `onOpenLink`）仍是 `openInAppBrowser` ——
  `pages/account.tsx` 的账户简介就走默认值，那里没有 feed 的 `viewStack`，只能开浏览器。
- 没有引第三方 linkify 依赖：需求只覆盖 `http(s)` 一种形态，引库反而要处理协议白名单、尾部标点这些同样的边界。已知取舍：邮箱与裸域名（不带协议头的 `skland.com/article?id=…`）**不识别**为链接 —— 抓包里简介全是纯文字，先把误报压到 0，需要时再放开协议前缀这一条件。

## `src/utils/videoProxy.ts`
**职责**：森空岛视频（HLS）的代理地址与 hls.js 参数 —— 详情播放器与网格悬停预览**共用同一份**。
**导出**：`toProxyUrl`（videoProxy.ts:43）、`needsVideoProxy`（:48）、`playableVideoUrl`（:56）、`createHlsConfig`（:68）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `MEDIA_SCHEME` / `PROXY_ORIGIN`（私有） | videoProxy.ts:25 / 37 | 自定义协议 `skland-media`；WebView2/Android 是 `http://skland-media.localhost/fetch`，macOS/Linux 是 `skland-media://localhost/fetch` |
| `toProxyUrl` | :43 | 拼 `?u=<encodeURIComponent(url)>` |
| `needsVideoProxy` | :48 | 只对 `skland-vod.hycdn.cn` 生效（图片 CDN 不需要代理） |
| `createHlsConfig` | :68 | `maxBufferLength: 24`、`enableWorker: false`、`lowLatencyMode: false`、`xhrSetup` 去掉 credentials |

**备注**：
- 抽出来是因为**两处必须完全一致**：一份写错就是「详情能播、网格预览黑屏」这种极难排查的差异。
- ⚠️ **`enableWorker: false` 不能省**：自定义协议 + worker 的组合在部分 WebView 版本上取不到数据（worker 内的 fetch 不受页面协议注册影响），表现为「能加载但永远没画面」。
- ⚠️ **`PROXY_ORIGIN` 的形态与平台强相关**：写成 `skland-media://` 时 WebView2 根本不拦截，请求直接失败、后端连一条 `[media-proxy]` 日志都没有。这是早期"推流页视频放不出来"的根因。
- 只代理视频、**不代理图片**：图片走 `<img>` 的 no-cors 加载不受 CORS 限制，而 hls.js 用 XHR 拉 m3u8 会被 CORS 拦下。

## `src/utils/oobe.ts`
**职责**：首次启动引导（OOBE）与主界面蒙版引导的完成状态读写封装：通过 `ConfigService` 读写 `oobe_completed` 与 `oobe_guide_completed`，并提供版本号与完成时间写入；读取失败按「未完成 / 未看过」处理。
**导出**：常量 `OOBE_COMPLETED_KEY`、`OOBE_VERSION_KEY`、`OOBE_COMPLETED_AT_KEY`、`OOBE_GUIDE_COMPLETED_KEY`、`OOBE_VERSION`、`OOBE_REPLAY_EVENT`、`OOBE_GUIDE_REPLAY_EVENT`；函数 `isOobeCompleted()`、`completeOobe()`、`isOobeGuideCompleted()`、`completeOobeGuide()`。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `OOBE_COMPLETED_KEY` | oobe.ts:4 | `"oobe_completed"`，当前是否已完成引导的布尔配置键 |
| `OOBE_VERSION_KEY` | oobe.ts:5 | `"oobe_version"`，引导流程版本键 |
| `OOBE_COMPLETED_AT_KEY` | oobe.ts:6 | `"oobe_completed_at"`，完成时间（ISO 8601）键 |
| `OOBE_GUIDE_COMPLETED_KEY` | oobe.ts:7 | `"oobe_guide_completed"`，主界面蒙版引导是否已看完/跳过的布尔配置键 |
| `OOBE_VERSION` | oobe.ts:8 | 当前 OOBE 版本号 `1` |
| `OOBE_REPLAY_EVENT` | oobe.ts:9 | `"replayOobe"`，window 自定义事件名：开发者页派发，`App` 监听后重新进入 `OobeFlow` |
| `OOBE_GUIDE_REPLAY_EVENT` | oobe.ts:10 | `"replayOobeGuide"`，window 自定义事件名：开发者页派发，`AppGuide` 监听后重新播放蒙版引导 |
| `isOobeCompleted()` | oobe.ts:13-20 | `await getConfig<boolean>(OOBE_COMPLETED_KEY) === true`；异常经 `logger.warn("Failed to read OOBE state", error, "OOBE")` 记录并返回 `false` |
| `completeOobe()` | oobe.ts:23-27 | 依次写入 `oobe_completed=true`、`oobe_version=OOBE_VERSION`、`oobe_completed_at=new Date().toISOString()` |
| `isOobeGuideCompleted()` | oobe.ts:30-37 | `await getConfig<boolean>(OOBE_GUIDE_COMPLETED_KEY) === true`；异常经 `logger.warn("Failed to read OOBE guide state", error, "OOBE")` 记录并返回 `false` |
| `completeOobeGuide()` | oobe.ts:40-42 | 写入 `oobe_guide_completed=true` |

**备注**：
- 无 `invoke`（经 `@/utils/configService` 的 `getConfig`/`setConfig`）、无 Tauri 事件、无 HTTP 端点。
- 配置键：`oobe_completed`、`oobe_version`、`oobe_completed_at`、`oobe_guide_completed`（`app_config.json`）。`main.tsx` 启动时以 `oobe_completed !== true` 判定 `needsOobe`；`OobeFlow` 完成时调用 `completeOobe()`；主界面 `AppGuide` 在引导看完或跳过时调用 `completeOobeGuide()`。
- 重播：开发者页派发 `OOBE_REPLAY_EVENT` / `OOBE_GUIDE_REPLAY_EVENT`；重播不改写完成标记，`AppGuide` 重播结束时会再次调用 `completeOobeGuide()`，OOBE 重播结束时由 `OobeFlow` 调用 `completeOobe()` 刷新完成时间。

## `src/utils/imageDownloadService.ts`

Feed 图片下载（原图保存到指定文件夹）的前端服务。

| 符号 | 说明 |
|---|---|
| `IMAGE_DOWNLOAD_DIR_KEY` | 配置键 `feed_image_download_dir`（与后端 `FEED_DOWNLOAD_DIR_KEY` 同值）；空串 = 使用默认目录 `图片/EndProtocol/Feed` |
| `getImageDownloadDir()` | `invoke("get_feed_download_dir")`，返回当前生效目录（后端已回落默认值）；失败返回空串 |
| `setImageDownloadDir(dir)` | 空串走 `removeConfig`（恢复默认），否则 `setConfig` 写入 |
| `pickImageDownloadDir()` | `invoke("pick_feed_download_dir")`，取消 / 移动端返回 `null` |
| `downloadImageToFolder(url)` | `invoke("download_feed_image", { url })`，成功返回 `{ ok: true, path, fileName, directory }`，失败返回 `{ ok: false, message }` |


## `src/utils/cloudService.ts`

**职责**：EndProtocol Cloud 的前端服务封装（528 行）。全部通过 Tauri `invoke` 调用后端 22 个 `cloud_*` 命令，统一返回显式失败结果 `CloudResult<T>`；不在前端持久化 token，也不直接发 HTTP 请求。包含登录后同步差异查询与覆盖本地封装，以及抽卡记录列表/上传/下载/对比同步封装。

**导出**：类型 `CloudGame`、`CloudCheckinStatus`、`CloudRunKind`、`CloudRunStatus`、`CloudUser`（含可选 `avatarUrl`，云服务自定义头像相对路径）、`CloudConfig`、`CloudTurnstileConfig`、`CloudUploadConfig`、`CloudHealth`、`CloudAuthResponse`、`CloudMeResponse`、`CloudConsent`、`CloudDataAccount`、`CloudDataSummary`、`CloudUploadResponse`、`CloudRevokeResponse`、`CloudScheduleInfo`、`CloudRoleStats`、`CloudRunSummary`、`CloudOverview`、`CloudRole`、`CloudRoleListResponse`、`CloudRunItem`、`CloudRunDetailResponse`、`CloudCheckinListResponse`、`CloudSyncAccountDiff`、`CloudSyncStatus`、`CloudOverwriteLocalResponse`、`CloudGachaRoleSummary`、`CloudGachaRolesResponse`、`CloudGachaMergeConflict`、`CloudGachaMergeResult`、`CloudGachaSummary`、`CloudGachaUploadResponse`、`CloudGachaDownloadResponse`、`CloudGachaSyncResponse`、`CloudResult<T>`；函数 `cloudGachaRoles`、`cloudGachaUpload`、`cloudGachaDownload`、`cloudGachaSync`、`cloudGetConfig`、`cloudSetBaseUrl`、`cloudHealth`、`cloudRegister`、`cloudLogin`、`cloudLogout`、`cloudMe`、`cloudGetSessionToken`、`cloudUpdateMe`、`cloudUploadAvatar`、`cloudRemoveAvatar`、`cloudGetData`、`cloudUploadData`、`cloudDeleteData`、`cloudGetOverview`、`cloudListRoles`、`cloudUpdateRole`、`cloudSyncStatus`、`cloudSyncOverwriteLocal`、`cloudListCheckins`、`cloudGetCheckin`。

**主要依赖**：`@tauri-apps/api/core`（`invoke`）、`@/utils/logger`（失败时 `logger.warn`）。

### 导出符号表

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `CloudSyncAccountDiff` / `CloudSyncStatus` / `CloudOverwriteLocalResponse` | cloudService.ts:348 / 361 / 378 | 同步差异与覆盖本地响应类型 |
| `CloudResult<T>` | :216 | 显式结果联合：`{ ok: true; value: T } \| { ok: false; error: string }` |
| `call` / `fail`（私有） | :226 / :220 | `call(action, command, args)` 统一 `invoke<T>(command, args)`，异常交给 `fail` 记录 `logger.warn` 并返回错误文案 |
| `cloudGetConfig` | :239 | `cloud_get_config` → 当前/默认服务地址与本地会话状态 |
| `cloudSetBaseUrl` | :243 | `cloud_set_base_url`，参数 `baseUrl` |
| `cloudHealth` | :249 | `cloud_health`，可选临时 `baseUrl` |
| `cloudRegister` | :255 | `cloud_register`，`email` / `password` / 可选 `displayName`、`turnstileToken` |
| `cloudLogin` | :269 | `cloud_login`，`email` / `password` / 可选 `turnstileToken` |
| `cloudLogout` | :281 | `cloud_logout` |
| `cloudMe` | :285 | `cloud_me` |
| `cloudGetSessionToken` | :294 | `cloud_get_session_token`，返回当前会话令牌（未登录 `null`），供内置浏览器注入云端网页登录态 |
| `cloudUpdateMe` | :289 | `cloud_update_me`，可选 `displayName` / `cloudEnabled` |
| `cloudUploadAvatar` | :309 | `cloud_upload_avatar`，入参 `dataBase64`（256×256 JPEG base64）与可选 `turnstileToken`（动作 `avatar`） |
| `cloudRemoveAvatar` | :320 | `cloud_remove_avatar`，删除云端自定义头像 |
| `cloudGetData` | :299 | `cloud_get_data`（云端数据摘要，不含凭据） |
| `cloudUploadData` | :307 | `cloud_upload_data`，`consent` / `consentVersion` / 可选 `autoSignRoleIds`、`auto`（自动上传：后端回填云端动态凭据并在无结构差异时返回 `skipped`；`CloudUploadResponse.skipped` 见 :112） |
| `cloudDeleteData` | :315 | `cloud_delete_data`（撤回同意并清云端数据） |
| `cloudGetOverview` | :319 | `cloud_get_overview` |
| `cloudListRoles` | :323 | `cloud_list_roles`，可选 `limit` / `offset` / `game` / `status` / `cloudSign` / `search` |
| `cloudUpdateRole` | :341 | `cloud_update_role`，`roleKey` / `cloudSign` |
| `cloudSyncStatus` | :385 | `cloud_sync_status`（本地与云端差异摘要） |
| `cloudSyncOverwriteLocal` | :389 | `cloud_sync_overwrite_local`（用云端配置覆盖本地凭据） |
| `cloudListCheckins` | :395 | `cloud_list_checkins`，可选 `limit` / `offset` / `kind` / `status` |
| `cloudGetCheckin` | :409 | `cloud_get_checkin`，参数 `runId` |
| `CloudGachaRoleSummary` / `CloudGachaRolesResponse` | :424 / :442 | 抽卡列表项（本地/云端记录数、最近同步、`cloudUpdatedBy` 等）与响应 |
| `CloudGachaMergeConflict` / `CloudGachaMergeResult` | :446 / :454 | 合并冲突项（`kind`/`seqId`/`resolution`（含 `pending` = 分歧未裁决）/`fields`/`overwritten`）与合并统计 |
| `CloudGachaSummary` / `CloudGachaUploadResponse` / `CloudGachaDownloadResponse` | :472 / :485 / :492 | 云端抽卡摘要、上传响应、下载响应 |
| `CloudGachaSyncResponse` | :501 | 对比同步响应：`mode`（`upload`/`download`/`merged`/`upToDate`/`conflict`）、`newer`、`authority`、`summary`、`merge`、`conflicts`；`mode: "conflict"`（歧义且无偏好，未写入）时附 `localOnlyRecords` / `remoteOnlyRecords` |
| `cloudGachaRoles` | :518 | `cloud_gacha_roles` |
| `cloudGachaUpload` | :524 | `cloud_gacha_upload`，参数 `roleKey` |
| `cloudGachaDownload` | :530 | `cloud_gacha_download`，参数 `roleKey` |
| `cloudGachaSync` | :536 | `cloud_gacha_sync`，参数 `roleKey`、`preference`（可选 `"cloud"`/`"local"`，仅在冲突/分歧时决定权威侧；不传且分歧时返回 `mode: "conflict"` 不写入） |

**备注**：
- 全部命令经私有 `call(action, command, args)` 以第二参数动态传入命令名，`ipc_index.md` 的字面量扫描无法捕获，已人工补录 22 行（调用方均指向本文件）。
- 页面侧内置插件 `src/plugins/builtin/cloud/` 使用本服务：概览 `CloudPage.tsx`、设置页 `CloudSettingsPage.tsx`、下钻 `GachaSyncModal.tsx` / `CheckinRolesModal.tsx` 与徽标 `badges.tsx` 共用模块级 store `syncStore.ts`（`cloudGachaRoles` / `cloudGachaSync` 等在 store 的 `runAction` / `refreshGachaRoles` 中调用；store 用 `useSyncExternalStore` 去重并发请求）；Turnstile 公开配置来自 `cloudHealth` 返回的 `turnstile.siteKey`。
- 无手动签到封装（已移除 `cloudCreateCheckin`）；仅客户端上传与同步读取，`cloudUploadData` / `cloudSyncOverwriteLocal` 对应的后端请求均附带 `X-EndProtocol-Client: endprotocol`。


## `src/utils/announcementService.ts`
**职责**：运营公告服务。启动时匿名拉取 manage 控制台（`https://admin.msk-network.cn/api/announcements`）发布的公告，只显示未读：`urgent` 级进入内存队列由 `AnnouncementHost` 直接弹窗、确认后计已读；`info` 级投递消息中心（`messageStore`），在消息里点击查看，消息被标记已读/移除时同步持久化已读。

**导出**：类型 `Announcement`；函数 `getPendingUrgent`、`subscribeUrgent`、`acknowledgeUrgent`、`checkAnnouncements`。

**主要依赖**：`@tauri-apps/api/core`（`invoke`）、`./configService`、`./messageStore`、`./logger`。

### 导出符号表

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `Announcement` | announcementService.ts:28 | 接口：`id`/`level`（`urgent`\|`info`）/`title`/`body`（Markdown）/`createdAt`/`updatedAt` |
| `getPendingUrgent` | :52 | urgent 队列快照（供 `useSyncExternalStore`） |
| `subscribeUrgent` | :56 | 订阅 urgent 队列变化，返回注销函数 |
| `acknowledgeUrgent` | :64 | 确认一条 urgent 公告：出队 + 写入已读 |
| `checkAnnouncements` | :157 | 启动入口（幂等，只执行一次）：拉取 → 过滤未读 → 分发 |

**备注**：
- 公告正文为 **Markdown**：urgent 弹窗与 info 消息均经 `@/components/plugin-readme`（`PluginReadme`）安全渲染，链接点击走应用内浏览器；info 消息带 `bodyMarkdown: true` 标记（见 [`components_dialogs.md`](components_dialogs.md) 的 `MessageCard`）。
- invoke 命令：`fetch_url`（走后端 reqwest，尊重全局代理设置）。
- 配置键：`announcement_read_ids`（字符串数组，跨重启记录已读，上限 200）。
- 消息 tag：`announcement-<id>`（`addMessage` 按 tag 去重）。
- 服务端数据契约由 endprotocol-manage Worker 的 KV 键 `announcements` 定义（无独立链接字段，链接直接写在 Markdown 正文里），客户端对条目做形状校验，任何解析失败静默降级为空列表。

## `src/utils/sklandWebAuthService.ts`
**职责**：内置浏览器打开森空岛网页时的登录态注入。森空岛网页端（www / game / act / wiki 共用同一套前端 SDK）用 js-cookie 读 `.skland.com` 上的凭证键，读到就把它塞进后续请求的 `cred` 头，并在首个 401 后自己 `/web/v1/auth/refresh` 换签名 token —— 所以只需要让那把 cookie 出现在页面的 `document.cookie` 里。时机由 WebView2 决定：原生 cookie 接口拒绝跨 host 作用域，注入必须发生在**页面已经站在森空岛上之后**，即首屏 `finished` 时让后端在页面里写 cookie 并刷新一次；写出来是域内 cookie，覆盖全部森空岛子域，整个应用会话内只有第一次打开会多一次刷新。账号取「动态默认账号」（设置里的固定账户，未固定则第一个森空岛账户），与 Feed 同一概念。
**导出**：`isSklandWebUrl`、`injectSklandWebSession`。
**主要依赖**：`@tauri-apps/api/core`（`invoke`）、`@/utils/logger`、`@/stores/guidePreview`（`isGuidePreviewActive`）、`@/utils/accountService`（`getSklandAccounts`）、`@/utils/feedAccountService`（`getFeedPinnedAccount`、`resolveFeedAccount`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `SKLAND_ROOT_DOMAIN` | sklandWebAuthService.ts:27 | 私有常量 `"skland.com"`；根域与其全部子域都算「森空岛相关网页」 |
| `isSklandWebUrl(url)` | :30-39 | `new URL` 后比对 hostname，仅 http/https 为真；非法 URL 返回 false |
| `resolveDefaultSklandUserId()`（私有） | :42-49 | `getSklandAccounts()` 的 userId 候选 + `getFeedPinnedAccount()` → `resolveFeedAccount`；无账户返回空串 |
| `injectSklandWebSession(webviewLabel)` | :57-77 | 引导预览态直接返回；解析默认账户为空则只记日志（以未登录打开）；否则 `invoke("browser_set_skland_session", { webviewLabel, userId })`，按返回值区分「已注入并刷新」与「jar 里已存在」两种日志。**永不抛出**：失败只 `logger.warn` |

**备注**：
- `invoke` 命令：`browser_set_skland_session`（字面量调用；其余 `browser_*` 走 `browserViewService.ts` 的动态 `run()`）。写哪把 cookie、为什么不是「正常登录」那把，见 [../backend/commands.md](../backend/commands.md) 的 `browser.rs` 一节 —— 写错键会让站点侧 Passport `inheritSession` 失败分支触发服务端登出，把桌面端共用的 cred 一起作废。
- 调用方仅 `src/components/in-app-browser.tsx`：在 `browser://page-load` 的 `finished` 分支里按 `payload.url` 判定森空岛地址后调用，并用 `sklandInjectedRef` 记住已处理的 label，**每个原生实例只试一次**（后端的值比对再兜一层）。地址判定与注入是两件事：`isSklandWebUrl` 给组件用作触发条件，不注入非森空岛地址。
- 引导预览（离线快照，`isGuidePreviewActive()`）期间不注入：没有真实账户，也不该为此联网。
- 非 Windows 平台若 wry 不支持 cookie 回读则整条链路按失败降级为未登录打开；注入是便利特性，不能变成打不开网页的理由。
