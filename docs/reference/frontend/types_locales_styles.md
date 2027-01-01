# 类型定义、国际化与全局样式 — 文件功能参考

> 逐文件精读生成。行号基于当前工作区版本，仅用于快速定位。

## `src/types/card-settings.ts`
**职责**：Dashboard 各类卡片的「配置(settings)」类型定义。每种卡片一个 settings 接口，通过 `CardSettingsMap` 按卡片类型 ID 注册成联合映射，供卡片配置读写时做类型索引。

| 类型 | 位置 | 说明 |
| --- | --- | --- |
| `SortOrder` (type) | card-settings.ts:3 | 排序方式联合类型：`"rarity" \| "name" \| "level"` |
| `CharacterListDisplayMode` (type) | card-settings.ts:5 | 角色列表显示列数：`"single" \| "double" \| "triple"` |
| `CharacterListCardSettings` (interface) | card-settings.ts:10 | 字段：selectedCharIds?: string[]（选中角色ID）、sortOrder?: SortOrder、displayMode?: CharacterListDisplayMode、roleId?: string（卡片级自定义角色ID，独立于 tab 的 defaultRoleId） |
| `AttendanceCardSettings` (interface) | card-settings.ts:20 | 字段：selectedRoleId?: string —— 作为签到账户的角色 |
| `AchievementCardSettings` (interface) | card-settings.ts:27 | 蚀刻章卡片。字段：selectedMedalIds?: string[]、featuredMedalId?: string、useDisplayList?: boolean、roleId?: string |
| `AccountInfoCardSettings` (interface) | card-settings.ts:37 | 字段：roleId?: string |
| `AccountProgressCardSettings` (interface) | card-settings.ts:44 | 字段：roleId?: string |
| `DomainInfoCardSettings` (interface) | card-settings.ts:51 | 字段：roleId?: string、domainId?: string（区域ID，默认第一个） |
| `SpaceshipCardSettings` (interface) | card-settings.ts:59 | 帝江号卡片。字段：roleId?: string |
| `RecruitmentCardSettings` (interface) | card-settings.ts（`SpaceshipCardSettings` 之后） | 公开招募卡片。字段：roleId?: string |
| `BuildingCardSettings` (interface) | card-settings.ts（`RecruitmentCardSettings` 之后） | 基地数据卡片。字段：roleId?: string |
| `TestCardSettings` (interface) | card-settings.ts:66 | 示例卡片。字段：customData?: any |
| `TodoCardSettings` (interface) | card-settings.ts（`TestCardSettings` 之后） | To-Do 卡片。字段：`listId?: string`（绑定到 `todo_lists` 中的一个列表） |
| `CardSettingsMap` (type) | card-settings.ts（文件末尾） | 卡片类型 ID → settings 接口的映射：character_list / attendance / achievement / account_info / account_progress / domain_info / spaceship / **recruitment / building** / test_card / **system_resource / todo**（新卡片在此注册）；文件顶部 `import type { SystemResourceCardSettings } from "./system-resource"` |
| `BaseCardSettings` (interface) | card-settings.ts:88 | 通用逃生舱口：`[key: string]: any` |

## `src/types/system-resource.ts`
**职责**：系统资源卡片的类型、指标目录与全局默认值；同时定义与后端 `SystemSnapshot` 对应的快照类型。
**导出**：`ResourceCategory`、`MetricDisplayMode`、`MetricValueKind`、`ByteUnitSystem`、`MetricPrecision`、`SystemResourceSizeTier`、`SystemResourceSizePreset`、`SIZE_PRESETS`、`sizeTier`、`ResourceMetricId`、`MetricDefinition`、`METRIC_CATALOG`、`METRIC_ORDER`、`ResourceMetricConfig`、`SystemResourceCardSettings`（含 `settingsVersion`、`rotateMs`）、`SystemResourceDefaults`（含 `rotateMs`）、`DEFAULT_SYSTEM_RESOURCE_DEFAULTS`、`ResourceGroupTemplate`（含 `tier`）、`RESOURCE_GROUP_TEMPLATES`、`REFRESH_PRESETS`、`RESOURCE_ACCENT_PRESETS`、`createMetricConfig`、`buildDefaultCardSettings`，以及快照类型 `SystemSnapshot`/`CpuSnapshot`（含 `frequencyIsActual`）/`MemorySnapshot`/`GpuSnapshot`/`DiskSnapshot`/`NetworkSnapshot`/`TemperatureReading`/`CpuCoreInfo`。

**要点**：`METRIC_CATALOG` 收录 17 个指标（CPU 3、GPU 5、内存 3、磁盘 3、网络 3），每项标注 `category/kind/labelKey/defaultDisplay/percentual/deviceScope`；`labelKey` 指向卡片 `locales/*.json`（`card:` 命名空间）。删除的指标：核心数（cpu_cores）、显存占比（gpu_memory_percent）、缓存（memory_cached）。`RESOURCE_GROUP_TEMPLATES` 定义 CPU / 内存 / 磁盘 / 网络（中卡 3×3）与 GPU / 性能总览 / 全量监控（大卡 4×3）预设组，每组带 `tier`。尺寸固定三档 `SIZE_PRESETS`（小 2×2 / 中 3×3 / 大 4×3），新增卡片时按预设确定尺寸且设置中不再允许更改；小卡仅允许 1 个指标，中/大卡按需配置全部不重复指标并通过分页查看。快照类型字段与 Rust `#[serde(rename_all = "camelCase")]` 一一对应。

## `src/types/todo.ts`
**职责**：To-Do 卡片/页面的数据模型、默认值与模板常量。
**导出**：`TodoPriority`(0-3)、`TodoSortMode`、`TodoFilter`、`TodoIconId`、`normalizeTodoIcon`、`TodoSubtask`、`TodoItem`、`TodoList`、`TodoDefaults`、`DEFAULT_TODO_DEFAULTS`、`TODO_COLORS`、`TODO_ICONS`、`PRIORITY_LABELS`、`PRIORITY_COLORS`、`TodoTemplate`、`TODO_TEMPLATES`、`SORT_MODE_OPTIONS`、`FILTER_OPTIONS`。

**要点**：一个 `TodoList` 对应一张卡片；`TodoItem` 含 `content/done/priority/due/tags/subtasks/note/order`；`TodoList.dailyResetEnabled`/`dailyResetTime`/`lastDailyResetDate` 保存每日定时清空设置。图标以 `TodoIconId` 持久化并由 `TodoIcon` 渲染；`normalizeTodoIcon` 将旧版 emoji 值迁移为图标 ID。`TODO_TEMPLATES` 提供 6 个面向游戏辅助场景的模板：`blank`（空白）/`daily`（每日任务）/`weekly`（周常任务）/`event`（活动限时）/`cultivation`（养成计划）/`resource`（资源规划），标题与事项文案均为 i18n key（前缀 `todo_template_`）。

## `src/types/charDetail.ts`
**职责**：角色详情接口（`CharDetailResponse`）与 Wiki 物品详情接口的完整响应类型；同时包含成就/蚀刻章数据类型。是最大的类型文件（350 行）。

**角色详情主链路**：

| 类型 | 位置 | 说明 |
| --- | --- | --- |
| `CharDetailResponse` | charDetail.ts:3 | 顶层响应：code / message / timestamp / data: CharDetailDataWrapper |
| `CharDetailDataWrapper` | charDetail.ts:10 | 包一层：`detail: CharDetailData` |
| `CharDetailData` | charDetail.ts:14 | 字段：base: BaseInfo、chars: CharacterItem[]、bpSystem?、dailyMission?、weeklyMission?、achieve?: AchieveData、currentTs?；dungeon/spaceShip/domain/quickaccess/config 均为 `any`（未建模） |
| `BaseInfo` | charDetail.ts:29 | 账户基础信息：serverName、roleId、name、createTime、saveTime、lastLoginTime、exp、level、worldLevel、gender、avatarUrl、mainMission、charNum、weaponNum、docNum |
| `MainMission` | charDetail.ts:47 | `{ id, description }` 主线任务 |
| `CharacterItem` | charDetail.ts:52 | 角色实例：charData: CharacterData、id、level?、evolvePhase?、potentialLevel?、talent?: TalentNodes、wikiItemId?；装备字段（weapon/bodyEquip/armEquip/firstAccessory/secondAccessory/tacticalItem/userSkills）均为 `any` |
| `CharacterData` | charDetail.ts:69 | 角色静态数据：name、avatarSqUrl/avatarRtUrl、rarity、profession、property、weaponType、skills: SkillInfo[]、illustrationUrl、tags、abilityTalents/combatTalents/cultivationTalents?: TalentInfo[] |
| `RarityInfo` / `ProfessionInfo` / `PropertyInfo` / `WeaponTypeInfo` | charDetail.ts:86 / :91 / :96 / :101 | 统一的 `{ key, value }` 枚举值对（value 为中文文案，如 "6"、"术师"、"寒冷"、"手铳"） |
| `SkillInfo` | charDetail.ts:106 | 技能：id、name、type: SkillTypeInfo、property、iconUrl、desc、descParams / descLevelParams: Record<string,any>、forms?: SkillForm[] |
| `SkillForm` | charDetail.ts:118 | 技能形态：type、name、iconUrl、descs: string[] |
| `SkillTypeInfo` | charDetail.ts:125 | `{ key, value }`（如 "普通攻击"、"战技"） |
| `TalentInfo` | charDetail.ts:130 | 天赋：id、name、iconUrl、desc、descParams?、lockedIconUrl |
| `TalentNodes` | charDetail.ts:139 | 已激活天赋节点集合：latestBreakNode、attrNodes（能力天赋）、latestPassiveSkillNodes（战斗）、latestFactorySkillNodes（制造）、latestSpaceshipSkillNodes（培养） |

**Wiki 相关（charDetail.ts:147 起）**：

| 类型 | 位置 | 说明 |
| --- | --- | --- |
| `WikiCatalog` / `WikiCatalogData` / `WikiCatalogEntry` / `WikiTypeSub` | charDetail.ts:150 / :157 / :161 / :166 | Wiki 分类目录树：typeMain → typeSub[]（typeSubId/typeSubName/items[]） |
| `WikiCatalogItem` | charDetail.ts:173 | 目录物品条目：itemId、name、iconUrl?、rarity?、type?，含 `[key: string]: any` |
| `WikiItemResponse` / `WikiItemData` | charDetail.ts:183 / :190 | 物品详情响应：`data.item: WikiItemDetail` |
| `WikiInlineElement` | charDetail.ts:195 | 文档内联元素，`kind: "text" \| "link" \| "image"` + text/image 载荷 |
| `WikiDocumentBlock` | charDetail.ts:202 | 文档块：`kind: "text" \| "heading3" \| "horizontalLine" \| "image" \| "quote" \| "table"`，含 parentId/align、text.inlineElements、tableList、tabList/tabDataMap |
| `WikiDocTab` / `WikiTabData` / `WikiTabIntro` | charDetail.ts:219 / :226 / :233 | 文档 Tab 型条目的页签定义（tabId/title/icon）、数据（intro/content/audioList）、页签头（name/type/imgUrl/description） |
| `WikiBlockDocumentEntry` / `WikiTabDocumentEntry` / `WikiDocumentEntry` | charDetail.ts:241 / :248 / :256 | 两种文档条目形态：block 型（blockIds + blockMap）与 tab 型（tabList + tabDataMap），`WikiDocumentEntry` 为二者联合 |
| `WikiAssociate` / `WikiSubTypeEntry` / `WikiTypeInfo` | charDetail.ts:259 / :267 / :273 | 关联对象、子类型映射、主/子分类信息（含 status/position/fatherTypeId/icon 等） |
| `WikiItemDetail` | charDetail.ts:287 | 物品详情主体：itemId、name、brief?、document{documentMap, associate, dotType, subTypeList, composite, disableCoverShowInDetail}、mainType/subType: WikiTypeInfo、status、publishedAtTs、lastAuditPassedAt、tagIds |

**其他**：

| 类型 | 位置 | 说明 |
| --- | --- | --- |
| `BpSystem` | charDetail.ts:310 | `{ curLevel, maxLevel }` 通行证等级 |
| `DailyMission` | charDetail.ts:315 | `{ dailyActivation, maxDailyActivation }` 每日活跃度 |
| `WeeklyMission` | charDetail.ts:320 | `{ score, total }` 周任务积分 |
| `AchievementData` | charDetail.ts:327 | 成就静态数据：id、name、initIcon、reforge2Icon、reforge3Icon、platedIcon、cateName、canCertify、cate、initLevel |
| `AchieveMedal` | charDetail.ts:340 | 已获得蚀刻章：achievementData、level、isPlated、obtainTs |
| `AchieveData` | charDetail.ts:347 | `{ achieveMedals: AchieveMedal[], display?: Record<string,string> }` |

## `src/types/dashboard.ts`
**职责**：仪表盘布局与标签页（Tab）配置类型：单张卡片的网格位置/设置、整盘配置、Tab 结构与可选图标常量。

| 类型 | 位置 | 说明 |
| --- | --- | --- |
| `CardType` (enum) | dashboard.ts:4 | 仅剩 `CHARACTER_LIST = 'character_list'`，注释标注 deprecated，为向后兼容保留 |
| `CardTypeId` (type) | dashboard.ts:10 | `string`，实际使用的卡片类型标识（新卡片不再进 enum） |
| `CardConfig` (interface) | dashboard.ts:12 | 单卡实例：id(UUID)、type、position(从0开始)、x?/y?/w?/h?（网格列/行/宽/高）、settings: CardSettings |
| `CardSettings` (interface) | dashboard.ts:23 | 通用设置：title?、collapsed?、selectedCharIds?: string[]（character_list 专用）。注意与 card-settings.ts 的分类型设置并存 |
| `DashboardConfig` (interface) | dashboard.ts:29 | `{ cards: CardConfig[], lastUpdated: number }` 整盘配置 |
| `DashboardTab` (interface) | dashboard.ts:35 | 标签页：id、name、icon、tags: string[]、cards、defaultRoleId?、createdAt、updatedAt |
| `TAB_ICONS` (const) | dashboard.ts:46 | 15 个可选图标名元组（home/chart/users/star/heart/bookmark/tag/folder/calendar/bell/settings/account/search/developer/projects），`as const` |
| `TabIcon` (type) | dashboard.ts:64 | `(typeof TAB_ICONS)[number]`，由常量反推的字面量联合 |

## `src/types/gacha.ts`
**职责**：抽卡（寻访）模块类型：卡池分类、单条记录、本地保存数据、同步进度/结果、meta 中的 Tab 定义、**《明日方舟》的卡池分类**。与后端 Rust 模型一一对应（注释标注了来源）。

> ⚠️ **`GachaRecord` 是两个游戏共用的唯一记录形状**：后端 `ArknightsGachaService::normalize`
> 在入库前已把明日方舟的记录转换过来（`rarity` 统一为星数、`seqId` 合成、`kind` 固定 `draw`），
> 因此前端统计/图表/筛选不需要按游戏分支。

| 类型 | 位置 | 说明 |
| --- | --- | --- |
| `GachaPoolKind` (type) | gacha.ts:2 | 卡池种类：`"special" \| "joint" \| "normal" \| "weapon"`（对应后端 meta tab key 前缀） |
| `GachaCategory` (type) | gacha.ts:5 | 页面分类 = GachaPoolKind + `"all"`（全部角色，不含武器） |
| `GachaRecord` (interface) | gacha.ts:15 | 单条记录：kind(draw/gift_intel_book)、poolId、poolName、nameText、charId?/charName?、武器字段 weaponId?/weaponName?/weaponType?、rarity?(**星数**，明日方舟已由后端 +1)、isFree?(仅终末地)、isNew?、gachaTs(毫秒时间戳字符串)、seqId(全局唯一序号；**明日方舟为后端合成的 `{poolId}\|{gachaTs}\|{pos}`**)、**pos?(仅明日方舟：同一次十连内的序号 0..9)** |
| `GachaPoolInfo` (interface) | gacha.ts:43 | `{ poolName, poolType }` 卡池信息 |
| `SavedWeaponGachaData` (interface) | gacha.ts:49 | 本地武器寻访存档：userId、serverId、lastSyncTime?、pools: Record<poolId, GachaPoolInfo>、records(从新到旧) |
| `SavedGachaData` (interface) | gacha.ts:59 | 本地抽卡存档，字段结构与 SavedWeaponGachaData 相同（**两个游戏共用**） |
| `GachaSyncProgress` (interface) | gacha.ts:69 | 同步进度事件：tabIndex/tabCount/tabKey/page/tabFetched/totalFetched/done + userId/serverId（**两个游戏共用同一事件**） |
| `GachaSyncResult` (interface) | gacha.ts:82 | 同步结果：syncedAt、newRecords、totalRecords、perTabNew: Record<tabKey, number>（**两个游戏共用**） |
| `GachaTab` (interface) | gacha.ts:92 | meta 卡池 Tab（**仅终末地**）：key（`special` / `joint:{poolId}` / `normal`）、label?、poolType、poolId? |
| **`ArknightsGachaCategory`** (interface) | gacha.ts:105 | **《明日方舟》卡池分类**（`GET /api/gacha/cate`）：`id`（即 `history` 的 `category` 参数）、`name`（**含 `\n`**）、`active?`。⚠️ 这是分类不是 Tab，且与记录里的 `poolId` 不是同一个概念 |

## `src/types/index.ts`
**职责**：公共/杂项类型出口：图标组件 props、账户模型与同步状态、服务器标签的双语映射常量及解析函数。

| 类型 | 位置 | 说明 |
| --- | --- | --- |
| `IconSvgProps` (type) | index.ts:4 | `SVGProps<SVGSVGElement> & { size?: number }`，图标组件通用 props |
| `AccountServer` (type) | index.ts:9 | `"1" \| "2" \| string`（1=官服，2=Bilibili） |
| `AccountSyncStatus` (type) | index.ts:10 | `"SYNCING" \| "FAILED" \| "HYTOKEN_EXPIRED" \| null` |
| `AccountLike` (interface) | index.ts:16 | 账户最小模型：id、nickname、level、server、avatar?、syncStatus? |
| `AccountStatusMeta` (interface) | index.ts:25 | 状态展示元数据：tone(success/warning/danger/default)、label?、showLed? |
| `SERVER_LABEL` (const) | index.ts:35 | `Record<"1"\|"2", {zh, en}>` 服务器双语标签（官服/Bilibili服） |
| `resolveServerLabel()` (function) | index.ts:43 | 按 lang（zh 之外一律 en）解析服务器标签，未知值回退为原始 server 字符串 |

## `src/types/arknights.ts`
**职责**：《明日方舟》前端数据类型（2026-11 新增），与后端 `src-tauri/src/models/arknights.rs` 一一对应；公开招募/基地数据卡片与 `/recruitment` `/building` `/game-data` 页面共用。只收录用到的字段（接口给的大字段不建模，后端解析时已忽略）。

**导出**：`ARKNIGHTS_DATA_VERSION`（=3，与后端 `models::arknights::ARKNIGHTS_DATA_VERSION` 同步）、`ArknightsProgress`、`ArknightsPlayerInfo`、`ArknightsStatus`、`ArknightsAp`、`ArknightsSecretary`、`ArknightsAvatar`、`ArknightsRecruitSlot`、`ArknightsBuilding`、`ArknightsLabor`、`ArknightsHire`、`ArknightsTraining`、`ArknightsTrainee`、`ArknightsTrainer`、`ArknightsRoomSegment`、`ArknightsTradingOrder`、`ArknightsOrderItem`、`ArknightsClue`、`ArknightsRoomChar`、`ArknightsTiredChar`、`ArknightsCampaign`、`ArknightsTower`、`ArknightsCharInfo`、`ArknightsStageInfo`、`ArknightsActivityProgress`、`ArknightsActivityZone`、`ArknightsActivityInfo`、`ArknightsNamedInfo`、`ArknightsRogue`、`ArknightsRogueRecord`、`ArknightsSandbox`、`ArknightsBossRush`、`ARKNIGHTS_MOOD_DIVISOR`（360000）、`ARKNIGHTS_MOOD_MAX`（24）、`arknightsMoodOf(ap)`、`arknightsMoodPercent(ap)`、`ARKNIGHTS_PORTRAIT_BASE`、`arknightsPortraitUrl(charId)`、`ARKNIGHTS_AVATAR_BASE`、`arknightsAvatarUrl(charId)`。

**要点**：
- `ArknightsRecruitSlot.state`：0=未开放 / 1=空闲 / 2=招募中；「已完成」= state 2 且 `finishTs` 已过（前端现算，见 `recruit-shared.ts`）。
- `building.hire` / `building.training` / `clue` 在真实返回里可能是 **null**（容器级 default），前端必须判空。
- `dataVersion` 为 0 表示旧格式缓存 —— `arknightsDataService` 自动强制刷新一次。
- 心情换算：`ap / 360000` = 0..24 点（`arknightsMoodOf`/`arknightsMoodPercent`）。
- 章节进度聚合：`activity[].zones[]` 逐区相加 `clearedStage/totalStage`；分区不下发名称，只做活动级聚合。
- **干员头像不在接口里**（`charInfoMap` 无图片字段、`charAssets` 实测空数组），但官方 CDN 有确定规律：**半身像** `https://web.hycdn.cn/arknights/game/assets/char/portrait/{charId}.png`（180×360，实测 12 个含 token 干员的 id 均 200）→ `arknightsPortraitUrl`；**方形头像** `https://web.hycdn.cn/arknights/game/assets/char_skin/avatar/{charId}%231.png`（180×180，实测 24/24 覆盖）→ `arknightsAvatarUrl`。⚠️ 小尺寸方块一律用后者——半身像塞进正方形缩略图会被 `object-cover` 裁成躯干、看不见脸。封面用接口自带的 `activityInfoMap[].picUrl`（约 57% 覆盖，**空时前端不渲染封面**，章节行降级为紧凑行、引航者试炼图标不渲染）。

## `src/types/feedWeb.ts`
**职责**：网页版 Feed 扩展类型与前端归一化 / 输入辅助函数；复用 `src/types/feed.ts` 的帖子、用户、图片与评论条目模型。

| 类型 / 函数 | 说明 |
|---|---|
| `FeedCate` / `FeedBoard` / `FeedBulletin` / `FeedLiveNav` / `FeedAttitudeOption` | 版区、公告、直播入口与帖子表态选项 |
| `FeedTagStats` / `FeedTagInfo` / `FeedTagFeedPage` | 话题详情、统计与分页流 |
| `FeedWebCommentPage` / `FeedCommentDraft` / `FeedCommentOrder` | 网页评论原始分页、评论提交草稿与排序 |
| `FeedMentionUser` / `FeedMentionPage` / `FeedCommentExtra` / `FeedCommentMention` | @ 提及候选、表情选择器条目（`emoji` / `sticker`）与已选提及 |
| `buildWebCommentDraft(options)` | 详情评论序列化：文本与 `@昵称` 拆段落为 `text` / `at` 内容 + `textSlice` / `atSlice`；小表情写 `[​文案​]`；大贴纸写 `{type:"emoji", id}`；图片进 `imageListSlice`（v1 `format`） |
| `FeedWebUserHit` / `FeedWebTagHit` / `FeedWebSearchPage<T>` | 搜索命中与分页响应 |
| `FeedUploadedImage` / `FeedDraft` / `FeedReplyRaw` | 上传图片、创作草稿与回复条目 |
| `webCommentEntries(rows)` | 将网页版 `{meta, subMetas}` 评论包装为通用 `FeedCommentEntry`，保留网页评论数据 |
| `buildWebCommentPayload(...)` | 生成旧版 `format` 与 slices 评论草稿 |
| `readLocalImageFile(file)` | 通过 WebView `FileReader` / `Image` 读取用户选取图片的 data URL 与尺寸 |
| `FeedImage` / `feedImageThumbnailUrl(image)` | 图片元数据类型与信息流缩略图选择器；优先 `thirdScreen` / `halfScreen` 档，避免列表卡片下载原图 |

## `src/locales/zh/translation.json`
**职责**：中文 i18n 资源，共 1628 行、1464 个叶子 key、30 个顶层命名空间；`media_feed_page` 含推荐流、搜索、作者主页、消息中心、收藏、合集、版区 / 话题、网页版评论、创作管理与正文折叠文案；`oobe` 为首次启动引导（5 步骤、语言下拉与功能卡片、账户连接、偏好设置、完成摘要）与主界面蒙版引导（步骤计数、按钮与 17 个功能页面/视图步骤）文案；`oobe.sample.*` 仅保留静态模板左下角角标 `oobe.sample.badge`（示例数据），模板业务文案全部复用各真实页面与 `card` 命名空间的既有 key；`settings.developer.*` 含引导回放卡（`guide_title`/`oobe_title`/`oobe_desc`/`mask_guide_title`/`mask_guide_desc`/`replay`）文案。
**顶层命名空间清单**（这是重点，要完整列出）：

| 命名空间/key 前缀 | 用途 | 大致行号 |
| --- | --- | --- |
| `startup.*` | Splash 启动文案（4 个 key） | :2 |
| `crash.*` | 崩溃提示与诊断导出文案（51 个 key） | :8 |
| `nav.*` | 顶部导航（dashboard/analytics/projects/team/calendar） | :61 |
| `menu.*` | 菜单（profile/settings/help） | :9 |
| `sidebar.*` | 侧边栏全部入口文案（含 characters/medals/attendance/gacha/todo/launcher/developer/cloud/plugins） | :14 |
| `common.*` | 通用文案：分页（common.pagination.* :32）、搜索、保存/取消/确认、刷新、删除/编辑、占位符统计卡片文案（totalRevenue 等模板遗留） | :31 |
| `filters.*` | 干员筛选器（profession/property/rarity/weapon/mainAttr/subAttr 及 all_* 全选项） | :78 |
| `settings.*` | 设置页总命名空间，`settings.title` :94 | :93 |
| `settings.general.*` | 通用设置：语言、主题（light/dark/system）、关闭窗口行为、托盘显示用户 | :95 |
| `settings.game_launch.*` | 游戏启动：取消下载行为、DX11 启动、校验线程数、游戏界面背景（视频/图片）、静默启动命令与启动选项 | :110 |
| `settings.appearance.*` | 外观：主题模式、主题色、窗口背景透明度/背景图/磨砂、**启动动画时长**（`splash_duration` / `splash_duration_desc` / `splash_duration_value` / `splash_duration_off`）（旧「毛玻璃清晰度」已随 Liquid Glass 重构移除） | :119 |
| `settings.system_resource.*` | 系统资源卡片全局默认值（刷新/单位/显示/精度/布局/阈值/曲线/主题色/默认模板） | :145 |
| `settings.todo.*` | To-Do 卡片全局默认值（排序/隐藏已完成/优先级/截止时间/颜色/图标） | :170 |
| `settings.developer.*` | 开发者模式开关与确认警告 | :139 |
| `settings.update_channel.*` | 更新通道（stable/preview） | :148 |
| `settings.update_source.*` | 更新源（github/mirror） | :156 |
| `settings.update.*` | 应用更新流程文案：检查/下载/安装、版本信息；Android APK 下载后提示用户在系统安装器中手动确认；许可证(AGPL-3.0)、开源致谢 | :164 |
| `settings.account.*` | 账户管理：森空岛账户/游戏角色绑定、登出（含设备认证）、密码/验证码/扫码登录全流程 | :194 |
| `settings.notifications.*` | 通知设置（email/push） | :289 |
| `settings.cache.*` | 智能缓存：模式、条目/大小上限、缓存资源列表状态 | :294 |
| `settings.logs.*` | 日志查看器：来源过滤、日志级别、清空 | :320 |
| `settings.characters.*` | 干员固定（pin）槽位设置、天赋分页（能力/被动/基建） | :334 |
| `dashboard.*` | 仪表盘卡片增删/编辑模式、空态引导；子组 `dashboard.add_card.*` :368 | :355 |
| `role_select.*` | 角色绑定选择弹窗 | :373 |
| `account_switch.*` | 账户切换弹窗（搜索/计数） | :382 |
| `tab.*` | 标签页 CRUD、搜索、删除确认 | :388 |
| `character_detail.*` | 角色详情页 Tab（skills/talents/info）与空态文案 | :413 |
| `messages.*` | 消息中心：相对时间（分钟/小时/天前）、展开收起、下载状态 | :427 |
| `announcements.*` | urgent 公告弹窗：`got_it`（确认按钮）；公告正文本身为服务端 Markdown | — |
| `browser.*` | 内嵌浏览器工具栏：前进/后退/刷新/打开外部/关闭等（9 个 key） | :681 |
| `tray.*` | 托盘悬浮面板：品牌标题、理智/每日活跃/每周事务/通行证标签、等级、已满/回满/下次回复、未选用户提示、显示主窗口/退出（13 个 key） | :660 |
| `launcher.*` | 启动器：安装/更新/校验修复/渠道切换/预下载/预下载中/预下载确认/启动设置/磁盘与文件扫描等完整流程；含 `launcher.game_group_endfield` / `launcher.game_group_arknights`（标题栏与切换栏按当前游戏取名，:795-796）、`launcher.no_announcements`（公告空态，:799）、`launcher.switch_channel_account_warning`（换服账号不互通提示，:815）、`launcher.switch_game_running`（游戏运行中禁止换服提示，:818）、`launcher.dir_locked_by`（安装目录被占用提示，body 列出占用进程，:819）、`launcher.prev_banner` / `launcher.next_banner` / `launcher.banner_page`（横幅翻页键 aria 标签，:820-822）；子分组 `launcher.sidebar.*`（游戏界面右侧官方社媒栏：标题/打开网页提示/仅支持扫码，:848）（本文件最大分组，143 个 key） | :707 |
| `todo_page.*` | To-Do 页面：标题/描述、导入导出、新建/搜索列表、分组、空态等 | :644 |
| `domain_page.*` / `spaceship_page.*` | 区域信息 / 帝江号页面（副标题、切换账户、空态等） | :145 / :152 |
| `recruitment_page.*` | 公开招募页面（**明日方舟**）：栏位 `{{number}}`、四种状态、剩余/完成时间、**联络次数** `hire_refresh`/`{{used}}/{{total}}`/`hire_refresh_ready`、空态 | :160 |
| `building_page.*` | 基地数据页面（**明日方舟**）：无人机（距补满 `{{time}}`）、宿舍休息、疲劳干员、各设施 `room_*`、`facility_room`/`facility_rooms`/`level_short`（槽位文案）、`facility_not_built`、`hire_refresh_next`/`hire_refresh_ready`、心情/订单/线索、训练室 | :175 |
| `gamedata_page.*` | 游戏数据页面（**明日方舟**）：主线进度、章节分组 `chapter_type_*`（别传 Side Story / 故事集 Story Collection / 插曲 Intermezzo / 活动 Event）、行内状态 `state_done`/`state_ongoing`、`max_kills`、`medal_progress`、`bp_level`、`relics`（Collectibles）、`bank_invest`（Investments）、`bossrush_name`（Trials for Navigator）、`bossrush_season`（第 N 期 / Season N）、`not_played`（暂无记录） | :214 |
| `oobe.*` | 首次启动引导（OOBE）：步骤标题/描述/导航、语言与功能卡片、账户空态/连接、偏好设置、完成摘要、动作按钮；以及主界面蒙版引导 `oobe.guide.*`（步骤计数/跳过/返回/下一步/开始使用与 17 个功能页面/视图步骤文案，39 个叶子 key）与静态模板角标 `oobe.sample.badge`（1 个叶子 key）（共 90 个 key） | :1474 |
| `cloud_page.*` | 云服务插件页面（原「云端签到」）：服务地址、登录/注册、云端账户、上传/撤回、同步差异与覆盖云端/覆盖本地弹窗、签到总览/角色/历史/详情、Turnstile 加载失败；文案已精简（zh/en 叶子 key 对称） | :1757 |

- **与 en/translation.json 的 key 差异**：无。zh 与 en 叶子 key 均为 1464 个，键集合完全一致，且两文件结构逐行对齐（行号一一对应）；`media_feed_page` 共 280 个 key。`media_feed_page.expand_body` / `collapse_body`（zh「展开全文」/「收起全文」，en「Read full post」/「Collapse post」）只给帖子详情正文折叠按钮用。
- **异常（两边共有）**：`settings.update` 内存在重复键 —— `latest_version` 同时出现于 :177 与 :187、`release_date` 同时出现于 :179 与 :188。JSON 解析时后者覆盖前者（zh 实际生效值为 :187 的“远端最新版本”、:188 的“发布日期”；en 同理）。建议后续合并为 `latest_version_remote` 之类的独立键。

## `src/locales/en/translation.json`
**职责**：英文 i18n 资源，与 zh 文件同为 1628 行、1464 个叶子 key、30 个顶层命名空间，行号与 zh 完全对应（见上表）。
- 主要差异仅在文案语言，个别本地化选择值得注意：`settings.characters.cultivation_talents` zh 为“基建技能”而 en 为 “O.M.V. Dijiang Skills”（帝江号相关译名）；`settings.logs.level_*` en 使用大写日志级别（DEBUG/INFO/WARN/ERROR），`source_frontend/source_backend` 缩写为 FE/BE。
- 同样存在 `settings.update` 的 `latest_version` / `release_date` 重复键（:177/:187、:179/:188），与 zh 完全一致。

## `src/styles/globals.css`
**职责**：全局样式与设计令牌（Tailwind CSS v4 + CSS 变量体系）。定义浅/深色主题变量、`@theme` 映射、**Liquid Glass 设计体系**（`lg-*` 类族，替代旧 glassmorphism 工具类）、统一动效令牌与游戏内技能文本标记样式。

> ⚠️ **Liquid Glass 重构（本节替换旧「玻璃拟态工具类」描述）**：旧 `glass-surface/glass-surface-strong/glass-field/glass-window/glass-backdrop/glass-control-surface/account-glass-*` 与 `--glass-blur` 等运行时可调变量已整体移除，改为 Apple HIG Liquid Glass 分层体系。唯一保留的旧类名是 `glass-surface` / `glass-surface-strong` 的**冻结件兼容别名**（映射到 `.lg-regular`），仅供冻结的 `char-select-modal.tsx` 使用，业务代码禁止再引用。

**内部结构**：

| 区间 | 内容 |
| --- | --- |
| 1 行 | `@import "tailwindcss"`（Tailwind v4 入口） |
| 3 行 | `@custom-variant dark` —— 深色变体以 `.dark` 类为作用域（`&:is(.dark *)`），即**类名切换式深色模式** |
| 5-24 行 | `@custom-variant narrow` / `@custom-variant wide` —— **窄屏模式变体**，只读 `<html data-narrow-layout="on\|off">`，**与视口宽度无关**（判据是操作系统，见 `utils/platform.ts` 的 `isNarrowLayout()`，仅 Android）。骨架层（侧边栏 / 标题栏 / 底部导航 / 窄屏顶栏 / FAB 贴底偏移）一律用这两个变体；`sm:` `md:` `lg:` `xl:` 只保留给页面内容自身的密度（字号、内边距、栅格列数） |
| 6-96 行 | `@layer base` 主题令牌：`:root`（7-66 行）浅色变量；`.dark`（67-95 行）覆盖为深色变量 |
| 98-151 行 | `@theme inline` —— 把 CSS 变量桥接为 Tailwind 语义色（`--color-background`、`--color-primary` 等）并派生 radius 刻度 |
| 159-190 行 | `.glass-field` 原生玻璃输入控件（底色 + 模糊位于 `::before` 独立层；`input/textarea/select` 因不支持伪元素改为直接铺底色、去掉模糊） |
| 162-163 行 | `color-scheme` 过渡、移动端点击高亮重置 |
| 166-171 行 | Tauri 窗口背景变量组 + `body` 背景色（浅/深两套） |
| 234-236 行 | `html[data-window-effects="fallback"] body` —— 无原生窗口磨砂的平台（Linux / WebKitGTK、开发态浏览器）改用不透明的 `--background`，让 `.dashboard-background` 的主题渐变像 Windows 一样渲染出来；属性由 `@/utils/platform` 的 `applyWindowEffectsSupport()` 在首屏前写入 |
| 238-261 行（规则在 258-261） | `html[data-window-radius="self"]` —— 无边框窗口的圆角兜底：仅 Linux（WebKitGTK）生效（Windows 交 DWM、macOS 交系统），用 `clip-path: inset(0 round 12px)` 挂在根元素上，而不是 `overflow:hidden`，因为后者裁不住 `fixed` 后代。**Windows 上窗口外沿的边框与圆角都不归本层管**：两者在客户区之外，由 DWM 绘制，任何 `border` / `box-shadow` / `outline` / `clip-path` 都碰不到。后端三步收敛：建窗 `.shadow(false)` 去掉 tao 的帧带（边框主因）+ `suppress_window_border` 关掉 `DWMWA_BORDER_COLOR` 描边 + `apply_rounded_window_corners` 显式设 `DWMWCP_ROUND` 补回圆角（**帧带同时也是 DWM 圆角的载体，去掉后圆角会一并消失**）。Windows 因此不需要 `data-window-radius="self"`，这与 `needsSelfDrawnWindowRadius()` 只返回 Linux 为 true 是一致的（见 `docs/reference/backend/bootstrap.md` 文末异常 11） |
| 262-297 行 | `.dashboard-background` 固定背景层（背景图 + 三层渐变叠加 + blur） |
| 约 730-755 行 | `.dashboard-veil` 壁纸压暗层：`fixed` 铺满、`background: var(--background)`、`opacity: var(--bg-veil-opacity)`。壁纸是任意图片且透明度可拉到 1、模糊可拉到 0，只靠薄玻璃挡不住，必须由这一层把整体亮度压下来，正文对比度才可控。浅色主题 0.45（白纱）、深色主题 0.68（深纱），由 `.dark` 覆盖。层级：`.dashboard-background`（壁纸）→ `.frost-main`（磨砂）→ `.dashboard-veil`（压暗）→ 内容层（z-10） |
| 约 760 行 | `.titlebar-shell`（`z-index: 10`）——标题栏必须叠在 veil 之上；底色已由 `.lg-sheet` 实底改为渐变磨砂（见 `.frost-main`，**仅数据模式**；游戏模式不铺磨砂层，标题栏直接露出背景） |
| 约 762-790 行 | 文字对比度兜底：`.adaptive-contrast-text` 取 `--foreground`；紧随其后的 `.codename-accent-text`（标题栏与设置页关于卡共用）用 `"Segoe Print", "Segoe UI", cursive` 手写体与 `--codename-gradient`（`:root` 浅色压深档 / `.dark` 亮档，血液红→宝石蓝，取自《终末地》华法琳主色调，与 `index.html` 的 `.startup-splash-codename` 同步）做纯文字渐变前景；`:is([class~="text-muted"], [class*="text-muted/"], text-gray-400/500/600)` 统一改为 `--muted`（**不再一律涂成 `--foreground`**，否则标题与次要信息同色、层级全丢）；`text-foreground/50`、`/60` 抬到 `--foreground`。**全局 `[class*="text-"]` 双向 text-shadow 已移除**（黑 55% + 白 65% 双层阴影会把中文小字号笔画染成灰边，形成「重影糊字」） |
| 206-224 行 | `.titlebar-mode-toggle` 标题栏模式切换胶囊动画（`--toggle-index` / `--toggle-from` 驱动的三态位移，旧 `.is-game` 右移写法已移除） |
| 226-227 行 | `::selection` 选区配色 |
| 约 1250-1410 行 | 动画 keyframes 与 `.animate-*` 工具类（含系统资源指标切换的 `.animate-resource-page`、截图预览 `.animate-screenshot-preview-zoom-in/out`（只缩放；入场 `backwards`，退场 `forwards` 后卸载）、`fade-in` 系列、`spin-slow`、侧栏抽屉的 `slide-in-left`、**顶部抽屉的 `slide-down-top`（`translateY(-100%)` → 0，移动端「更多工具」抽屉入场，同样只动 transform 不做淡入，fill-mode 为 `backwards` 以免终态残留把面板永久变成 backdrop root）**，以及启动器下载按钮的 `.launcher-download-arrow`：只对 SVG 内部的 `<g>` 做 transform + opacity，不承载玻璃层也没有 backdrop-filter 后代，因此不受「opacity < 1 即成为 backdrop root」约束） |
| 257-265 行 | Banner 轮播「翻页推动」动画：`@keyframes banner-push-in/out-left/right` 与 `.animate-banner-push-*` 工具类（dashboard 游戏模式底部宣传图使用） |
| 游戏切换过渡 | 切游戏走**整页推移**（旧页往一个方向退出、新页从另一方向进入），位移由 `layouts/dashboard.tsx` 的 rAF 驱动 —— 两页位置都由同一个进度算出，CSS 要写两套 keyframes 且难以保证严格同步（一边先到、一边后到就穿帮了）。**只动 transform，不做淡入**：opacity < 1 会让元素成为 backdrop root，自身与后代的 backdrop-filter 当场失效，玻璃退化成半透明色块（见上「backdrop root 约束」） |
| 267-283 行 | 页面转场（`.page-transition-enter/slide-up/scale-in`）与列表项级联动画 `.animate-list-item`（8 档 40ms 阶梯延迟） |
| 285-287 行 | 减少动态效果偏好下关闭系统资源指标切换动画 |
| 1835-1858 行 | 滚动条：全局 `scrollbar-width: none` + `::-webkit-scrollbar` 宽高 0；被 `overlayScrollbar.ts` 接管的容器（`data-ovs`）用 **`scrollbar-width: thin`**（约 8px）并配 `scrollbar-color` 给滑块上色。**不要写回 `auto`** —— 那是按平台默认宽度（125% DPI 实测 17px），会在内容右侧占掉一条，表现为「右边空了一块」；**也不要再给容器写 `overflow-y: overlay`**，该值已退化为 `auto` 别名（见 `overlayScrollbar.ts` 的注释）。另注意 Chromium 121+ 中 `scrollbar-width`/`scrollbar-color` 一旦非默认，整套 `::-webkit-scrollbar*` 会失效，故 webkit 规则只作旧引擎回退 |
| 约 644-908 行 | **玻璃拟态工具类**（详见下表；底色与 `backdrop-filter` 均在 `::before` 独立层，定位上下文在 `@layer components`） |
| 377-422 行 | 交互动效工具类：`.interactive-hover`、`.card-hover`、`.button-hover`、`.icon-hover`、`.nav-hover`、`.list-item-hover`、`.input-hover`、`.chip-hover`、`.switch-hover`、`.checkbox-hover`、`.modal-hover`、`.tooltip-hover`、`.dropdown-item-hover`、`.table-row-hover`、`.link-hover` |
| 424-430 行 | 状态发光阴影：`.shadow-glow-success/danger/warning`（深色模式加强） |
| 432-463 行 | 技能描述富文本标记：`.ba-tag`、`.ba-at-*` / `.ba-hash-*` / `.ba-tips-*` 系列属性关键字配色（cryst/key/vup/poise/speedup/slow/spellburst 等） |
| 文件末尾（`html { transition: color-scheme }` 之后） | **移动端适配层**（新增，见下方「移动端适配层」小节） |

**移动端适配层**（文件末尾）：

桌面端直接改出来的界面在手机上有一类**共性**问题：交互只在「悬停」时存在。**Tailwind v4 的 `hover:` 变体被包在 `@media (hover: hover)` 里**（见 `tailwindcss/dist/lib.js` 的 `static("hover", …)`），因此在触屏设备上 `group-hover:opacity-100` **完全不生效** —— 那些「悬停才出现」的编辑 / 删除 / 更多按钮在手机上不是「不好看」，而是**永远点不到**。这一层用几条规则系统性解决：

| 类 / 规则 | 作用 |
| --- | --- |
| `@media (hover: none) { .hover-reveal { opacity: 1 !important } }` | **悬停才出现的控件在触屏上改为常驻**。必须**未分层**（unlayered）写在文件末尾：CSS 层叠里未分层声明的优先级高于 `@layer utilities`，才能压过 JSX 里的 `opacity-0`。桌面端行为不变（`@media (hover: none)` 只在真正没有悬停能力的设备上命中） |
| `.touch-target { min-width: 44px; min-height: 44px }` | **最小可点区域**。手指接触面比鼠标指针大得多：44×44 是 Apple HIG 与 WCAG 2.5.8（Target Size Minimum, AA）共同给出的下限。用 `min-width/min-height` 而非固定尺寸 —— 按钮内容仍按原样排布，只是命中区域被撑到 44px |
| `.safe-bottom` / `.safe-bottom-4` / `.safe-bottom-6` / `.safe-bottom-fixed` | **安全区**：内容区与固定底栏避开 Android 手势条 / iOS Home 条。`env()` 在桌面 webview 恒为 0px，对桌面零影响 |
| `.scroll-touch` | 移动端惯性滚动（`-webkit-overflow-scrolling: touch`）+ `overscroll-behavior: contain`（避免外层 overscroll 触发页面级橡皮筋） |
| `.mobile-bottom-nav` | 移动端底部导航条：固定在视口底部，底部留出安全区，左右也留出刘海区（`layouts/dashboard.tsx` 里 `MobileBottomNav` 的外层类） |
| `.mobile-top-bar` | 移动端顶栏：`sticky top-0`，`padding-top: var(--safe-area-top)`（Android 15+ 强制 edge-to-edge，状态栏会压住内容） |
| `.mobile-sheet` | **移动端底部抽屉**（Bottom sheet）：从底部升起的面板，顶部两角圆角、底部贴边，内部纵向滚动。`max-height: calc(100dvh - var(--safe-area-top) - 2rem)` —— 用 `dvh`（动态视口高度）而非 `vh`，移动端浏览器地址栏收起/展开时 `vh` 不变、面板会超出实际可见区域 |
| `.mobile-sheet-grip` | 抽屉顶部的「抓手」（drag handle），纯装饰但能暗示可拖动 |
| `@media (hover: none) { select, input[type=checkbox], input[type=radio] { min-height: 2.25rem } }` | 表单控件在触屏上要更大：原生 select 在 12px 字号下几乎点不中 |
| `@media (hover: none) { .lg-hoverable:hover { background-color: transparent } … }` | **触屏上的「hover 粘住」**：移动端 Safari/Chrome 的已知行为 —— 点过的元素会保持 hover 态直到点别处，于是玻璃按钮点过一次后长期保持高亮，看起来像「卡住了」。这条规则在触屏上撤掉 hover 底色、只保留 `:active` 反馈 |
| `@media (hover: none) { .card-hover:hover, .interactive-hover:hover, … { transform: none } }` | 触屏上的 hover 位移会「点一下弹一下再弹回」（观感是抖动）：禁用位移，保留按压反馈 |

**关键变量（`:root`，7-66 行）**：
- 色阶：`--default-50…900`、`--primary-50…900`、`--danger-50`
- 语义色：`--primary`、`--accent`、`--success`、`--info`、`--warning`、`--warning-dark`（浅色压深 `#b45309`，`.dark` 覆盖为 `var(--warning)` —— 它只当文字用，深色底上原压深值对比不足）、`--danger` 及各自 `-foreground`
- **文字专用色**（当同一颜色既要当背景/边框又要当文字时，文字走这一套，保证 ≥4.5:1）：
  - `--primary-text`：由 `applyPrimaryTextColor()`（`src/utils/theme.ts`）按当前底色动态计算并写入内联样式，浅色主题混黑、深色主题混白，只调明度不换色相。默认值 `#4f46e5`。**`text-primary` → Tailwind `text-primary-text`**（由 `@theme inline` 的 `--color-primary-text` 映射）
  - `--success-text` / `--warning-text` / `--danger-text` / `--info-text`：浅色主题取压深版（`#15803d` / `#b45309` / `#b91c1c` / `#1d4ed8`），深色主题回退原状态色（原色在 `#18181b` 上已 ≥4.71:1）。对应工具类 `text-success-text` / `text-warning-text` / `text-danger-text` / `text-info-text`
  - 原状态色（`text-success` 等）在浅色底上只有 2.2 / 2.1 / 3.6 / 3.4 : 1，**禁止再用于文字**，只留给背景、边框、图标描边
- 表面：`--background`、`--foreground`、`--surface`、`--overlay`、`--field`、`--content1/2/3`、`--muted`、`--separator`、`--border`、`--ring`、`--radius`
- HeroUI 桥接：`--heroui-primary`、`--heroui-primary-300`、`--heroui-foreground`、`--heroui-danger`、`--heroui-success`、`--heroui-warning`、`--heroui-default-400`（59-65 行，均指向上述变量）
- **玻璃参数（173-250 行 `:root`）**：`--bg-opacity`(0.33)、`--bg-image`、`--bg-image-opacity`(0.5)、`--bg-blur`(16px) 属于背景层（设置页滑杆运行时改写）；玻璃材质自身的参数集中在 §①②③④⑤⑥ 六组令牌（`--lg-blur`/`--lg-saturate`/`--lg-density`/`--lg-fill-*`/`--lg-edge*`/`--lg-media-*`），**全部静态且只此一处**，禁止在组件或运行时另写第二份（旧 `--glass-blur`、`glass_clarity` 链路已整体移除）。- **`--bg-opacity` 的适用范围**：`body` 的 `rgba(255,255,255,.33)` / `rgba(10,12,16,.33)` 只在有原生窗口磨砂的平台（Windows Acrylic、macOS Vibrancy）成立——系统层在窗口背后提供模糊背衬，半透明主体才观感正常。Linux（WebKitGTK）拿不到任何系统级效果，同一份半透明底色会让整窗透出桌面、主题渐变只渲染一半，观感等同「纯透明」；因此 `html[data-window-effects="fallback"]` 下 `body` 改为不透明 `--background`。

**主题切换 / 深色模式实现**：
1. 深色由 `@custom-variant dark`（:3）定义，JS 在 `<html>` 上挂 `.dark` 类（而非 `prefers-media-query`）驱动；`.dark` 块（67-95 行）覆盖颜色变量，`color-scheme` 由 light 翻转为 dark。
2. **窄屏模式与深色模式同一套机制**：`narrow:` / `wide:`（:5-24）读 `<html data-narrow-layout>`，属性由 `applyNarrowLayoutMode()`（`utils/platform.ts`，`main.tsx` 首帧前调用）与 `index.html` 的启动内联脚本写入。因此「窗口被拖窄」不会触发任何骨架层切换 —— 早先这里是 `lg:` 媒体查询，桌面窗口缩到 640px 以下就会切到窄屏版式，桌面标题栏（含窗口控制按钮与 `data-tauri-drag-region`）被 `hidden lg:block` 藏掉，窗口既不能拖也关不掉。
2. `:root` 与 `.dark` 的变量经 `@theme inline`（98-151 行）映射为 Tailwind 的 `bg-background`、`text-foreground`、`bg-surface`、`border-border`、`text-primary` 等工具类，实现全站一键换肤。
3. 主题色（accent）改写 `--primary*` / `--accent` 变量即可全局生效；多处用 `color-mix(in oklab/oklch, var(--primary) …)` 派生 hover/发光色，因此换色自动跟随。

**Liquid Glass 体系（约 173-807 行）**：

> 🎨 **全应用玻璃参数统一（唯一入口）**：所有 `lg-*` 材质只引用 `:root` 里的这一组令牌，
> 不再有第二处模糊半径 / 底色不透明度 / 边缘高光。改玻璃观感 = 改这 5 段令牌。

| 类/令牌 | 行号（约） | 用途 |
| --- | --- | --- |
| ① 材质基参数 `--lg-blur`(20px) / `--lg-saturate`(1.6) | 173-181 | **全应用唯一的模糊半径与饱和度**；此前 regular/clear/control/field/material 各写一个数（20/14/16/12/22），同名控件深浅不一 |
| `--lg-tint-light` / `--lg-tint-dark` / `--lg-tint` | 179-181 | 玻璃底色调，`.dark` 下自动切到深色支 |
| ② 密度 `--lg-density` + 倍率 `--lg-k-control/field/material` | 183-205 | 变体差异只剩“同一块玻璃的浓淡”：`control = density×0.90`、`field = ×1.08`、`material = ×0.87`；深色主题另行下调 `--lg-k-material`（0.64 → 46%）保持深色内容层不发灰。**原 `--lg-alpha-sheet`(94%/92%) 与 `--lg-fill-sheet` 已随 `.lg-sheet` 一并移除**（标题栏/侧边栏改为渐变磨砂，不再铺实底） |
| ③ 边缘/阴影 `--lg-edge`、`--lg-edge-top`、`--lg-ring-edge`、`--lg-ring-edge-top`、`--lg-edge-layers`、`--lg-edge-glint`、`--lg-shadow-*` | 241-256 | 边缘高光为**柔光带**而非 1px 实线：`--lg-edge`（环边）与 `--lg-edge-top`（顶部提亮）是低不透明度半透明白（浅色 0.40/0.32，深色 0.16/0.12），叠在 backdrop 处理过的背景上、颜色随背景透出；`--lg-ring-edge`/`--lg-ring-edge-top` 定义带 blur（1px / 1.5px 带 -0.5px 扩散）的组合阴影，`--lg-edge-layers` 是两者的合并引用，各玻璃层 `::before` 只写 `box-shadow: var(--lg-edge-layers)`；`--lg-edge-glint`（0.24）供实底玻璃（primary/danger 按钮、开关滑块、标题栏拨杆）引用。全部 theme 化（`.dark` 覆盖），禁止再写回 `inset 0 0 0 1px` 硬边或组件内写死白色 rgba |
| ④ 交互填充 `--lg-interactive-soft/-/strong`、`--lg-hairline`、`--lg-inset-alpha`、`--lg-tag-alpha`/`--lg-tag-fg` | 216-232 | 玻璃上的 hover/选中/内嵌块；浅色压暗、深色提亮（旧 `hover:bg-white/10` 在浅色下几乎不可见）。**`--lg-inset-alpha` 是「压暗比例」不是「实度」**：浅色 10%（合成到白卡约 `#e3e3e3`）/ 深色 14%，用于 `.lg-inset`（代码块、分组底、**分段控件轨道**、空态占位方块、**进度条轨道**）。历史上浅色曾是 55%，叠 `#171717` 合成出 `rgb(127,127,127)` 的中灰板（主题模式轨道、空态方块因此发脏），且进度条填充（`--primary`）对轨道只剩 **1.09:1**、填了多少几乎看不出；降到 10% 后填充对轨道 **3.48:1**。**小标签必须用 `.lg-tag` 而非 `.lg-inset`**：两者当前数值相同（浅色都是 10%）但语义不同、必须分开 —— 标签底是贴着文字的、其深浅直接决定可读性，不允许跟着轨道/占位块一起被调；`.lg-tag` 走独立的 `--lg-tag-alpha`（浅色 10% / 深色 16%）与 `--lg-tag-fg`（浅色 `--muted` / 深色 `--foreground`），实测 **浅色 6.65:1、深色 9.79:1**，均过 WCAG AA 4.5:1 |
| ⑤ 最终填充色 `--lg-fill-regular/-control/-field/-material/-material-flat/-clear/-media` | 227-245 | `color-mix(primary X%, tint / alpha)` —— 主题色一变全部玻璃同步变，无需逐处改色。`--lg-fill-material-flat` 是 `.lg-material-flat` 专用：**没有 `backdrop-filter` 就没有「透出壁纸」这层信息**，只能把实度抬一档（`calc(alpha-material + 14%)`，与 `--lg-fill-drawer` 同一手法、同一抬升量）来维持可读性 |
| ⑥ 媒体层 `--lg-media-tint` / `--lg-alpha-media` | 199-203 | 压在视频/壁纸上的 HUD（游戏模式）：文字恒为浅色，底色固定深色支，只让通透度随主题微调 |
| `.lg-regular` | 285-305 | **功能层 regular**：控件/导航/浮层默认变体（blur/saturate/密度全部来自令牌）。**宿主类一律不在此处写 `position/z-index`**——非分层声明会压过 `@layer utilities` 的 Tailwind 定位工具类，导致 `lg-regular + fixed/absolute` 的浮层定位整体失效（历史 bug：消息 flyout、select 菜单、tooltip 全部错位）；定位上下文统一由 `@layer components` 的 `:is(...)` 规则供给 |
| `.lg-clear` | 307-338 | **功能层 clear**：悬浮于照片/视频等丰富背景；`::after` 暗化层浅色 35% / 深色 12%（HIG 可读性兜底） |
| `.lg-sheet` | — | **已移除**。标题栏/侧边栏原先用它铺近乎不透明的实底，现改为 `.frost-main` 渐变磨砂（无底色） |
| `.frost-main` / `.frost-with-sidebar` / `.frost-drawer` | 约 385-500 | **渐变磨砂层**（替代 `.lg-sheet`）：`backdrop-filter` + `mask-image` 的全屏覆盖层，模糊与遮罩同放 `::before`。纵向遮罩（标题栏：top→bottom 衰减）+ 横向遮罩（侧边栏：left→right 衰减）用 mask 多图层语法取并集，合成连通的 L 形强区——标题栏与侧边栏的磨砂连成一片，左上角无断裂。令牌 `--lg-frost-fade`(28px 衰减距离) / `--lg-frost-titlebar-h`(44px 标题栏本体高) / `--lg-frost-blur-delta`(12px 模糊增量)；衰减终点即用户设定的 `--bg-blur`。窄屏（`html[data-narrow-layout="on"]`）下 `.frost-with-sidebar::before` 只保留纵向（标题栏）遮罩——窄屏没有左侧栏，横向遮罩会在左侧多出一条没有内容的磨砂竖带（`@supports` 老 WebKit 兜底同步处理）。移动端抽屉用 `.frost-drawer`（fixed 定位、**无遮罩**、宽度恒等于 `--frost-sidebar-w`）+ **自带近实底填充 `--lg-fill-drawer`**（见下条）。**游戏模式不铺磨砂层**（原 `.frost-titlebar-only` 已移除）：背景是视频，标题栏要的是背景本身的清晰度，不再叠 backdrop-filter |
| `.frost-drawer` 的填充与层级 | 约 587-640 | 抽屉是 `fixed z-50` **压在页面内容之上**，与桌面侧边栏（flex 兄弟节点、右邻才是内容层）的采样对象不同：它去采样下面的卡片/文字，故 `::before` 额外铺 `--lg-fill-drawer`（material 密度再抬 14%）。**三条 Android 实测红线，改动前务必读注释**：① 抽屉**不写任何 `mask`**——`backdrop-filter` 与 `mask-image` 同元素时 Android WebView(Chromium 134) 会让 mask **静默失效**，磨砂变成硬边矩形并多盖出 `--lg-frost-fade`(28px)，即「右边缘样式不对」的根因；② 宽度 = `--frost-sidebar-w`（不再 +fade）；③ `.frost-drawer` 必须 `z-index: -1`——它从 `.frost-main` 继承 `z-index:0` 且是定位元素，会盖住**没有定位祖先**的内容（标签页那一段），而导航项因 `relative group` 带定位能正常显示，症状正是「标签页看不见但点得到」 |
| 前缀顺序（`backdrop-filter` / `mask-image`） | — | **必须 unprefixed 在后**。Lightning CSS（Vite 8 / Tailwind 4 压缩器）把 `-webkit-x` 与 `x` 视作同一属性、后者胜出；若手写 `-webkit-backdrop-filter` 放在 `backdrop-filter` 之后，压缩后会**只剩前缀版**，而 Android WebView 不认前缀（`CSS.supports("-webkit-backdrop-filter") === false`），磨砂整体退化为 `none`。现写法：基础规则只留 unprefixed，`-webkit-*` 一律包在 `@supports not (...)` 里兜底老 WebKit |
| `.lg-control` | 340-359 | 功能层控件底（开关/复选/分页/圆钮）。**自身不写 `background`**——透明底由 `@layer components` 的 `:is(...)` 规则统一提供，见下条 |
| `.lg-control.lg-solid` + `[aria-checked="true"]` / `[data-state="checked"]` | 约 551-578 | **实底玻璃**：`::before` 只保留边缘内高光、不铺填充。填充用 `background-color` 书写（**不可用 `background` 简写**）——简写不可过渡，会在铺上 `bg-primary` 的同一帧整块消失，开关/复选因此闪一下；`.lg-control::before` 自身带 `transition: background-color var(--lg-dur-base)` 负责淡出。主色/危险色按钮与选中态开关复选本身就是实色，若再叠一层 `--lg-fill-control`（深色约 84% 的 tint）会把 `bg-primary` 压成灰紫；配合 `--primary-foreground` 深色下取近黑，文字直接读不出。组件里凡是 `<玻璃类> + bg-primary/bg-danger` 的组合都必须加 `lg-solid` |
| `.lg-field` | 361-396 | 功能层输入字段；`:is(input,textarea,select).lg-field` 替换元素直接铺实底并禁用模糊 |
| `.lg-material` / `-sub` / `-row` | 399-427 | 内容层标准材质（卡片/列表/分区），与功能层共用同一套 blur/saturate。**滚动分层约束**：材质层 `::before` 是宿主的 `inset:0` abspos 子元素，会随滚动内容一起平移裁掉——玻璃宿主（`lg-regular/clear/control/field/material` 与冻结别名 `glass-surface*`）**自身禁止挂 `overflow-auto/scroll`**，需要滚动的容器必须拆成「外层挂玻璃类 + 内层 overflow-y-auto（同圆角）」两层（`overflow-hidden` 纯裁切不受限）。全站违规点已于蚀刻章修复时清零：medal-browser 章列表/搜索下拉、achievement-modal 条带、developer 日志、characters/settings/dashboard-sidebar 下拉、ui/select、card-context-menu、char-select-modal 下拉。**调用时的两条硬约束**：① 宿主上**不能再写 `bg-*` 底色**——`@layer utilities` 排在 `@layer components` 之后，`bg-surface` 会覆盖宿主规则的 `background: transparent`，玻璃直接变实色；② 宿主/祖先**不能带 `opacity < 1`**，视频帖评论面板那种 `transform + opacity` 滑出之所以仍然合规，是因为展开态恒 `opacity-100`、收起态已 `inert` + `pointer-events-none`（看不见就不算退化），**新增常驻半透明态时必须去掉 opacity 过渡** |
| **`.lg-material-comment`** | 约 886（令牌 `--lg-alpha-material-comment` 在 :289 / :529） | **评论区专用纯色叠加层**（2026-12）：与 `.lg-material-row` 同一套噪点/描边，但填充走独立令牌 `--lg-alpha-material-comment`（浅色 **72%** / 深色 **56%**，比 `-row` 的 40% 实得多），**且没有 `backdrop-filter`** —— 它总是嵌在 `.lg-material` 里面，再叠一层模糊就是「玻璃里套玻璃」，两层都得合成（见 :797 的嵌套约束）。⚠️ **目前无调用点**（feed 详情页 2026-12 改为卡片叠层后已移除，见下条），类定义保留是因为令牌与 `-sub`/`-row` 同族，将来若要「贴在一整块玻璃内部的评论条」仍可用。**不要把它推广到列表行**：`-row` 的调用点要的就是轻透感 |
| **`.lg-stage-mica`** | 约 924（兜底变量 :267-279 / :516-529） | **媒体舞台底板**（2026-12）：不再用 `bg-black`，改成「近黑/近白中性底 + 图片边缘主题色的径向染色」（mica 观感）。`background-color: var(--stage-base)`；`background-image` 是 `--lg-noise` + `radial-gradient(130% 115% at 50% 50%, transparent 38%, var(--stage-glow) 100%)` —— **中心透明、只在四缘上色**，因为画面居中时眼睛比较的是「画面边缘 ↔ 留边」，中间那一圈被画面盖住，染色铺在那里纯属浪费还会让留边看起来更脏。整层**必须不透明**（翻页时下层页的留边会从上层透明留边里透出来，见 `ui_components.md` 的 media-pager）。`--stage-*` 全部由 `hooks/useStageBackdrop` 在运行时算出，`:root`/`.dark` 里各有一套**兜底值**（`--stage-base`、`--stage-glow` + 9 个浮层控件色：`--stage-fg` / `-fg-soft` / `-fg-muted` / `-dot-off` / `-chip-bg` / `-arrow-bg` / `-arrow-bg-hover` / `-scrim-from` / `-scrim-via`），保证 JS 没跑完时也有可读配色。⚠️ 不要在组件里再写死 `text-white` / `bg-black/45`，用上述变量 |
| **`.lg-material-flat`** | 约 855-905 | **无模糊内容材质**（2026-12）。与 `.lg-material` 同一套画布/噪点/描边/投影，但**没有 `backdrop-filter`**，填充改用 `--lg-fill-material-flat`（material 密度 + 14%）。**按同时挂载的模糊实例数选择**：内容层模糊本身合法，预算是一屏 ≤8 个并发模糊实例；**未虚拟化、实例数随数据增长的容器必须用 flat**。当前先例：① Feed 发现/搜索等未虚拟化网格卡片；② 截图图库缩略图网格（不分页不虚拟化，且 16:10 主体已被封面图铺满，壁纸只在圆角漏出几像素，模糊收益低）；③ **feed 详情页视口外的评论卡**（`IntersectionObserver` 按视口判定，屏外的用 `-flat`；条数随翻页无上限）；④ **卡内含有 `backdrop-filter` 子件时的宿主**（feed 详情的互动条含 2 个 `lg-control`、视频滑出面板含 `GlassButton` 返回键）—— 此时选 flat 是因为嵌套禁令（见 `.lg-material-comment` 条与「性能预算」）。⚠️ ④ 的反面同样成立：把卡内按钮换成不带 `.lg-control` 的变体后，宿主可升回 `.lg-material`；判断时先看 `variant`。反向约束：flat 卡内也不要再塞 `backdrop-filter` 子件，角标/浮层统一用实色（`MEDIA_BADGE_CLASS` 是范例）。⚠️ Feed 首页 stream **不是 flat 的适用场景**：它已由 TanStack Virtual 虚拟化，overscan=1，帖子必须用 `.lg-material` 真毛玻璃；改回 flat 会退化成普通半透明底。未虚拟化的无限列表仍必须用 flat。`::before` 只承载 `box-shadow: var(--lg-edge-layers)`；无原生磨砂平台（`data-window-effects="fallback"`）退化为纯 `--surface` 实底 |
| `.lg-scrim` | 708-712 | 全屏遮罩（黑 35% + `blur(calc(--lg-blur * 0.4))`）。它是玻璃浮层的**祖先**（modal 的 `Backdrop` 包着 `Dialog`），入场必须用 `@keyframes lg-backdrop-in`（背景色渐显）而不是 opacity 淡入，否则内部弹窗的玻璃在入场期间会发虚 |
| `.dashboard-card-shell` | 438-467 | **仪表板卡片壳（唯一约束点）**：`:has(> div > .lg-material)` 检测到卡片根自带材质时退位为透明纯容器；始终负责圆角/裁切/阴影 |
| `.lg-native` | 476-490 | 原生磨砂窗口层（托盘 Acrylic）：不叠 webview 模糊，只压渐变 |
| `.glass-surface` / `.glass-surface-strong` 兼容别名 | 511-534 | **冻结件专用**：映射到 regular 变体，仅供 `char-select-modal.tsx`；其余代码禁止使用 |
| `@layer components` 定位上下文 + 统一状态类 | 约 1010-1035 | 给玻璃宿主补 `position:relative; z-index:0` **和 `background: transparent`**（作用范围含 `.lg-regular/.lg-clear/.lg-control/.lg-field/.lg-material/.dashboard-card-shell/.glass-surface/.glass-surface-strong` 全部八类；**`.lg-material-flat` 故意不在其中**——`background: transparent` 会抹掉它自己的填充，见上条）；并提供 `.lg-hoverable` / `.lg-hoverable-soft` / `.lg-selected` / `.lg-hairline` / `.lg-thumb` / `.lg-inset` / **`.lg-tag`（小标签/徽章专用，满足对比度）** / `.lg-media-chip` / `.lg-glass-interactive`（玻璃层交互提亮，**唯一实现**：`hover`/`active` 只给 `::before` 加 `filter: brightness()`，强度由 `--lg-glass-hover`/`--lg-glass-active` 分档，见下「backdrop root 约束」）/ `.lg-media-chip-interactive`（只给媒体层胶囊设强度变量 1.08/0.94，提亮本身由 `.lg-glass-interactive` 的规则完成，两者在 JSX 里成对出现）/ **`.lg-edge-danger`**（危险态：把 `--lg-edge-layers` 整条重写成 danger 色柔光带，用于「停止游戏」之类需要强调边缘的胶囊）—— 组件内**禁止**再写 `hover:bg-white/10`、`hover:bg-default-100`、`bg-default-100/50` 这类硬编码底色。**透明底必须留在本层**：未分层的 `background` 声明会压过 `@layer utilities` 的 `bg-*` 工具类，`lg-control + bg-primary` 就只剩 `::before` 的玻璃层（历史上深色主题下主按钮文字读不出，就是这个）|
| **媒体层（`.lg-media-chip`）上不得写 `border` 宽度类** | 约 1063-1085 | `.lg-hairline` **只设置 `border-color`、不产生边框**：banner 保留了 `lg-hairline` 却看不见任何线，正是因为没有 `border` 宽度。给胶囊补一个 `border` 会凭空画出 1px 实线 —— 浅色主题下 `--separator` 接近白色，压在深色媒体玻璃上就是一道硬边高光（与 banner 的柔和过渡不一致），且 1px 实线 + `border-radius` + `backdrop-filter` 合成时圆角裁剪不做抗锯齿，边缘呈台阶状。需要强调边缘时用 `.lg-edge-danger` 换柔光带颜色。**注意自定义属性的 var() 在声明处求值**：子树上改 `--lg-edge` 不会让 `:root` 算好的 `--lg-edge-layers` 重新解析，必须整条重写 `--lg-edge-layers` |
| `html[data-window-effects="fallback"]` | 639-648 | 无原生磨砂平台：只抬 `--lg-density`（92% / 深色 90%），派生档位随 calc 一起抬高 |
| `.titlebar-mode-toggle` | 739-782 | 标题栏**三态**分段控件（数据/游戏/森空岛）：玻璃底落在 `::after`（`::before` 被拨杆占用），与 `.lg-control` 同一套 tint/密度/主题色 |
| `.titlebar-mode-toggle::before` | 1282-1317 | 拨杆本体。**宽度 = `calc((100% - 6px) / var(--toggle-items, 2))`**、位移 = `translateX(calc(var(--toggle-index) * 100%))` —— 项数从 2 变 3 只需改 `--toggle-items`，不用动样式。挂载动画 `titlebar-knob-in` 从 `--toggle-from` 滑到 `--toggle-index`，缓动用 `--lg-ease-inertia`（约 5% 过冲，实测 inertia 峰值 1.0529 / spring 1.098） |
| `@keyframes titlebar-knob-in` | 1321-1328 | 拨杆挂载动画，`from` / `to` 都由 CSS 变量给出。**它只在 `::before` 被重建时才会重放** —— 所以调用方必须给 `ToggleGroup` 一个随切换变化的 React `key`（见 `custom-titlebar.tsx`），否则 React 复用子树、动画只播一次 |
| `.hls-video-shell:fullscreen` | 约 1348-1380 | HLS 播放器全屏铺满（`100vw × 100vh` + `max-height:none`）。全屏元素进 top layer 后祖先的 `overflow-hidden` / `max-height` 不再约束它，但**自身尺寸仍取原计算值**（推流页外层带 `aspect-ratio` + `max-height:52vh`），不显式铺满就只剩一小块 |
| `.hls-video-shell input[type=range]` | 同上 | 进度条 / 音量条的原生轨道与滑块统一透明：交互与无障碍语义留给 range，视觉由旁边自绘的 div 承担 |
| `@keyframes flip-out` / `.flip-out` | 约 1552-1578 | 内容详情视图的**关闭**动画：`opacity 1→0` + `scale(0.98)`，`--lg-dur-base` + `--lg-ease-exit`，`transform-origin: center center`，`pointer-events: none` 防连点。⚠️ fill-mode 是 `forwards`（**退出**动画的豁免，见下条约定）——用 `backwards` 会在动画结束到卸载之间闪回一帧全不透明。**不做反向 FLIP 缩回卡片**：详情打开期间列表是卸载的，缩回去只露出空背景 |
| `@keyframes feed-post-switch-next` / `-prev` 与 `.feed-post-progress-bar` | `.feed-view-enter` 之后 | 详情内手动切条的主体方向性滑入淡入（`translate3d(±28px,0,0) scale(0.994)` → 原位，`--lg-dur-base`）及顶栏细加载条的不定态横移（`translateX(-100% → 310%)`，1.05s 循环） |
| `@keyframes feed-view-enter` / `.feed-view-enter` | 约 1600 | 详情关闭时的**底层视图交叉淡入**：`opacity 0→1`，时长/缓动与 `.flip-out` 同步（`--lg-dur-base`）。这是退出过渡的短暂豁免（结束后恢复 `opacity:1`，不长期停留半透明），配合详情淡出避免中间露出空背景；fill-mode 用 `backwards` |

**动效令牌（`:root` 内，「动效令牌」注释块）**：`--lg-dur-fast`(180ms)/`--lg-dur-base`(260ms)/`--lg-dur-press`(340ms)/`--lg-dur-slow`(420ms)/`--lg-dur-page`(500ms) 五档时长——fast 只给颜色/背景等瞬时反馈，press 是 hover 位移与开关滑块的档位；`--lg-ease-standard`(0.2,0,0,1)/`--lg-ease-emphasized`(0.16,1,0.3,1)/`--lg-ease-glide`(0.33,1,0.68,1，位移主力，无过冲)/`--lg-ease-spring`(0.34,1.2,0.64,1，hover/按压缩放这类小反馈)/`--lg-ease-inertia`(0.34,1.4,0.64,1，滑块/拨杆/指示器的位移——过冲必须够明显才有惯性，spring 的 1.2 只有约 4%，49px 的拨杆才弹 2px，肉眼等于没有；实测峰值 inertia 1.053 / spring 1.098)/`--lg-ease-exit`(0.4,0,1,1) 六族缓动；`--lg-shift-1/2/3`(8/16/24px) 位移尺度。`@theme` 另将 Tailwind 的 `--default-transition-duration/timing-function` 指到 press/glide，裸 `transition-*` 不再落回 150ms/ease。全部 keyframes 与 `.animate-*`、`.interactive-hover`/`.card-hover` 等工具类统一引用这些变量；`scale-in` 入场幅度为 `-8px + scale(0.9)`、slow 档、`transform-origin: top center`。**入场动画约定**：只做位移/缩放（transform），**不做淡入**——`opacity` 一旦小于 1，该元素及后代的玻璃在整段动画里都会失效；fill-mode 一律用 `backwards`（`.animate-scale-in` / `.animate-resource-page` / `.animate-list-item` / `.page-transition-*` / `.animate-banner-push-in-*` / `.elapsed-digit` 已统一，`.titlebar-knob-in-*` 原本就是），只有**退出**动画保留 `both`/`forwards`（`.animate-banner-push-out-*` / `.flip-out`）——`both`/`forwards` 会把动画属性永久留在元素上，使它成为 backdrop root 并废掉自身及后代的玻璃（退出动画的元素随即被卸载，代价为零）。理由与实测数据见上「backdrop root 约束」。

**⚠️ Tailwind v4 属性映射陷阱（写过渡前必读）**：`translate-*` / `scale-*` / `rotate-*` 工具类编译成**独立的 CSS 属性** `translate` / `scale` / `rotate`，**不是 `transform`**（Tailwind 自己的 `transition-transform` 输出的是 `transition-property: transform, translate, scale, rotate`，v4 特意补齐了这三者）。因此组件里手写 `[transition:transform_…]` 对它们**完全不过渡**——位移与缩放会瞬跳，表现为「卡片 hover 没有效果、开关滑块瞬移」。本仓库组件的 arbitrary 过渡一律并列写 `transform_…,translate_…,scale_…`（32 处已统一）；`transition-all` 不受影响，无需处理。

**为什么模糊写在 `::before` 上（沿用旧实现的 WebKitGTK 规避）**：
- 玻璃宿主（`.lg-regular/.lg-clear/.lg-control/.lg-field`）元素本身只保留透明背景 + 外阴影，底色、噪点纹理与 `backdrop-filter` 全部移到 `::before { position:absolute; inset:0; z-index:-1; border-radius:inherit; pointer-events:none }`。这里的「透明背景」由 `@layer components` 声明，不在宿主选择器里直接写——否则会压掉调用方追加的 `bg-*` 工具类。
- 起因是 Linux（WebKitGTK）的合成 bug：运行时改写模糊半径（旧 `glass_clarity` 设置）时，WebKit 会把背景模糊层重新合成到元素内容之上，整张卡片连同文字变成糊掉的方块。新体系把模糊半径固化为静态令牌并移除 glass_clarity 链路（`theme.ts` 的 `applyGlassClarity`、`main.tsx`/`tray-panel.tsx` 的读取、设置页滑条与 locale 键均已删除），风险源头不复存在。
- 伪元素要落在内容下方，父级必须是「定位元素 + 层叠上下文」，`@layer components` 统一补 `position: relative; z-index: 0`。
- `<input>/<textarea>/<select>` 是替换元素、不渲染 `::before`，因此 `:is(input, textarea, select).lg-field` 直接铺底色并删掉 `backdrop-filter`。

**backdrop root 约束（玻璃「变成半透明」的三条路径，改玻璃交互前必读）**：
CSS Filter Effects L2 规定，元素一旦成为 backdrop root，其内部的 `backdrop-filter` 只能采样这个 root **内部**已绘制的内容。玻璃层采样不到背后的壁纸/视频，模糊当场失效，只剩那层半透明填充——观感就是「毛玻璃变成一块半透明色」。本仓库实际踩过三条：

| 触发写法 | 表现 | 正确做法 |
| --- | --- | --- |
| 玻璃**宿主或祖先**上出现 `filter`（含 Tailwind 的 `brightness-*` / `blur-*` / `drop-shadow-*` 这类 `filter` 工具类） | 鼠标一浮上去玻璃就没了（历史用例：`.lg-media-chip-interactive:hover` 的 `filter: brightness(1.08)`、`GlassButton` secondary/outline 的 `hover:brightness-105`、`dashboard-fab` 的 `hover:brightness-110`） | 提亮一律走 `.lg-glass-interactive`（globals.css:895 起）：`filter` 加在 `::before` 玻璃层上，模糊与提亮同时生效（`::before` 自身的 `filter` 不影响它自己的 `backdrop-filter`，实测成立） |
| 玻璃**宿主或祖先**的 `opacity < 1`（静态写死，或入场动画里的淡入帧） | 整段动画期间玻璃发虚；遮罩是玻璃祖先时尤其明显（modal 的 `Backdrop` 就包着 `Dialog`） | **入场动画只动 transform，不做淡入**：`scale-in` / `lg-float-in` / `fade-in` / `slide-up` / `slide-down` / `page-*` / `list-item-in` / `resource-page-enter` 的 opacity 帧已全部删除（`.animate-fade-in` 现在只有 8px 位移、没有淡入）。遮罩改用 `@keyframes lg-backdrop-in`（globals.css:1193：只渐变 `background-color`，容器 opacity 恒为 1，连遮罩自身的模糊都不受影响）。`@keyframes lg-fade-in`（1175）保留，但**只能用在既不是玻璃宿主、也不是玻璃祖先的层**上 |
| `animation` 的 fill-mode 为 `both` / `forwards`（终态被永久保留） | 元素**永久**丢失自身及后代的玻璃（历史用例：`.animate-scale-in` + `lg-regular` 的右键菜单、下拉、浮层） | 入场动画一律 `backwards`（100% 帧等价于基础样式，结束时不跳变；delay 期间仍保持 0% 帧不闪现）。只有**退出**动画（`.animate-banner-push-out-*`）才保留 `both`——元素在动画结束后才被卸载 |

> **唯一允许淡入的地方：大图查看器**（`components/ui/image-viewer.tsx` 的 `.viewer-shell-in`）。
> 它是铺满全屏的纯黑浮层，里外都**没有** `backdrop-filter`，opacity 淡入不会破坏任何玻璃；
> 而一个 95% 黑的整屏浮层如果只能硬切出现，观感比「黑底一帧怼脸」更差。
> 新增淡入前先确认目标层**不是玻璃宿主、也不是玻璃祖先**，否则仍然违规。
> **退出**方向的 `opacity` 不受此限（`.flip-out` 就带淡出）：元素本来就要消失，玻璃退化成一团半透明没人看得出。

> **安全区（实测无副作用，可放心使用）**：静态或动画的 `transform`（含 Tailwind v4 的独立属性 `translate` / `scale` / `rotate`）、`will-change: transform`、静态 `opacity: 1`、`isolation: isolate` 都不构成 backdrop root。所以「位移 + 缩放」的入场动画可以保留，玻璃在动画进行中与结束后都完整。
> 实测口径：Chrome / Edge（无头模式，与 WebView2 同引擎）在棋盘背景上取像素方差——正常毛玻璃 ≈ 0（棋盘被糊平）；命中上面三条分别是 76.5（宿主 `filter`）、86.5（宿主 `opacity`）、25.99（fill-mode `both` 保留终态）、13.96（遮罩 opacity 淡入时的后代玻璃）；而只做 transform 的入场动画是 0.39～0.45，与静止玻璃无差别。
> 另注：`.lg-glass-interactive::before` 的 `transition` 简写会整体覆盖 `.lg-control::before` 更早的 `background-color` 过渡，所以那条已把两个属性并列写全——改它时不要只留 `filter`，否则开关/复选的选中态会从淡变回硬切。

**性能预算**：backdrop-filter 同屏实例 ≤ 8（全屏 scrim 计 2）；内容层一律零模糊，玻璃实例集中在导航/标题栏/浮层；嵌套不得超过一层。

**其他说明**：`--bg-image` 变量在 `.dashboard-background`（177 行）作为第一层背景图使用，配合 `--bg-image-opacity` 与 `--bg-blur` 实现设置页“背景图片/透明度/磨砂”三项配置；`.dashboard-veil` 再叠一层与主题同色的压暗（`--bg-veil-opacity`，浅色 0.45 / 深色 0.68），保证壁纸透明度拉满、模糊归零时正文仍然可读。**全局 `[class*="text-"]` text-shadow 已移除**——它曾是「文字在花壁纸上不糊」的手段，实际把中文小字号笔画染成灰边、形成重影，改为靠压暗层 + 实底解决。

## `src/App.css`
**职责**：遗留的 Vite/Tauri 启动模板样式（116 行），仅包含 demo 页用到的 logo、容器、按钮与系统深色适配；与 globals.css 的设计令牌体系无交集，疑似未被业务代码引用。

| 区间 | 内容 |
| --- | --- |
| 1-7 行 | `.logo.vite:hover` / `.logo.react:hover` 的辉光滤镜 |
| 8-22 行 | `:root` 字体族（Inter 等）、字号 16px、浅色文字/背景色 |
| 24-31 行 | `.container` 居中纵向 flex 布局 |
| 33-42 行 | `.logo` 尺寸与 `.logo.tauri:hover` 辉光 |
| 44-47 行 | `.row` 横向居中 |
| 49-61 行 | `a` 链接色（#646cff）与 `h1` 居中 |
| 63-92 行 | `input, button` 统一外观（圆角 8px、白底、阴影）、hover/active 边框态 |
| 94-96 行 | `#greet-input` 外边距（模板 greet 功能残留） |
| 98-116 行 | `@media (prefers-color-scheme: dark)` 深色适配：反色文字/背景、链接改青色、输入按钮半透明黑底 |

- **深色实现方式差异**：App.css 用系统媒体查询 `prefers-color-scheme`，而 globals.css 用 `.dark` 类 —— 两套机制并存，若 App.css 仍被引入会产生冲突的深色规则。
