# Tauri 命令层（IPC 入口）— 文件功能参考

> 逐文件精读源码生成。行号基于当前工作区版本，仅用于快速定位。
> 覆盖范围：`src-tauri/src/commands/` 下 24 个命令文件（另有 `mod.rs` 共 25 个 `.rs`），当前参考表收录 **250 个不同命令名**；源码含 271 处命令注解（平台 `cfg` 门控的重复版本按名去重）。另有 APK 安装插件命令，见 [`apk-installer` 插件](bootstrap.md#src-tauri-plugins-apk-installer)。注册入口见 `src-tauri/src/lib.rs` 的 `generate_handler!`。

> **平台门控（Android/iOS）**：命令名集合在桌面与移动端**完全一致**（`generate_handler!` 不按平台裁剪），差异只在实现——桌面专属能力在移动端是返回明确错误的 stub，共 5 组：`launcher_browse_folder` / `pick_steam_icon` / `pick_steam_icon_source`（`rfd` 对话框）、`check_update_endpoint` / `install_update_endpoint`（updater 插件）、`capture_screen` / `finish_screen_pick`（GDI 取色）、`save_tab_snapshot`（PrintWindow 快照）、`minimize_window` / `toggle_maximize_window`（窗口化语义，移动端 no-op）。完整差异表见 [docs/development.md](../../development.md) §2.1。

## 命令速查表

| 命令名 | 定义位置 | 参数 | 返回 | 内部调用 |
| --- | --- | --- | --- | --- |
| `get_accounts` | commands/account.rs:16 | `state: State<Arc<Mutex<AccountService>>>` | `Result<Vec<AccountInfo>, String>` | `ConfigService::get_all`、`AccountService::get_cached_accounts` / `AccountService::get_accounts` |
| `get_skland_accounts` | commands/account.rs:65 | `state: State<Arc<Mutex<AccountService>>>` | `Result<Vec<SklandAccountInfo>, String>` | `AccountService::get_skland_accounts` |
| `save_skland_account` | commands/account.rs:74 | `state`、`cred: String`、`token: String`、`user_id: String` | `Result<bool, String>` | `AccountService::save_skland_account` |
| `get_skland_account_roles` | commands/account.rs:89 | `state`、`user_id: String` | `Result<AccountLoginResult, String>` | `AccountService::get_skland_account_roles` |
| `get_skland_user_info` | commands/account.rs:102 | `state`、`user_id: String` | `Result<SklandUserInfo, String>` | `AccountService::get_skland_user_info` |
| `get_skland_user_info_by_cred` | commands/account.rs:129 | `state`、`cred: String`、`token: String` | `Result<SklandUserInfo, String>` | `AccountService::get_skland_user_info_by_cred` |
| `get_skland_games` | commands/account.rs:115 | `state`、`user_id: String`、`force: Option<bool>` | `Result<Vec<SklandGameInfo>, String>` | `AccountService::get_skland_games` |
| `add_account` | commands/account.rs:143 | `state`、`login_request: LoginRequest` | `Result<AccountLoginResult, String>` | `AccountService::add_account` |
| `logout_account` | commands/account.rs | `state`、`account_id: String`、`keep_device_token: Option<bool>` | `Result<bool, String>` | `AccountService::logout_account`（**只解绑单个角色**，保留父账户与凭据） |
| `delete_skland_account` | commands/account.rs:171 | `state`、`user_id: String` | `Result<bool, String>` | `AccountService::delete_skland_account`（**彻底删除父账户 + 全部角色 + 全部凭据**） |
| `batch_logout` | commands/account.rs:169 | `state`、`account_ids: Vec<String>` | `Result<bool, String>` | `AccountService::batch_logout` |
| `refresh_accounts` | commands/account.rs:179 | `state` | `Result<AccountRefreshResult, String>` | `AccountService::refresh_accounts` |
| `send_verification_code` | commands/account.rs:188 | `state`、`request: SendCodeRequest` | `Result<bool, String>` | `AccountService::send_verification_code` |
| `add_account_by_code` | commands/account.rs:201 | `state`、`login_request: CodeLoginRequest` | `Result<AccountLoginResult, String>` | `AccountService::add_account_by_code` |
| `gen_scan_login` | commands/account.rs:214 | `state` | `Result<ScanLoginInfo, String>` | `AccountService::gen_scan_login` |
| `scan_status` | commands/account.rs:223 | `state`、`scan_id: String` | `Result<ScanStatus, String>` | `AccountService::scan_status` |
| `add_account_by_scan` | commands/account.rs:236 | `state`、`scan_code: String`、`expected_user_id: Option<String>` | `Result<AccountLoginResult, String>` | `AccountService::add_account_by_scan` |
| `save_selected_roles` | commands/account.rs:250 | `state`、`cred`、`token`、`user_id`、`selected_roles: Vec<RoleDisplayInfo>` | `Result<Vec<AccountInfo>, String>` | `AccountService::save_selected_roles` |
| `get_selected_account` | commands/account.rs:266 | `state` | `Result<Option<String>, String>` | `AccountService::get_config_service` → `ConfigService::get("selected_account_id")` |
| `set_selected_account` | commands/account.rs:277 | `state`、`account_id: String` | `Result<bool, String>` | `ConfigService::set("selected_account_id", …)` |
| `check_and_refresh_cred` | commands/account.rs:295 | `state`、`user_id: String` | `Result<Option<(String, String)>, String>` | `AccountService::check_and_refresh_user_cred` |
| `authorize_role_u8token` | commands/account.rs:325 | `state`、`role_id: String` | `Result<RoleU8AuthResult, String>` | `AccountService::authorize_role_u8token` |
| `revoke_role_u8token` | commands/account.rs:338 | `state`、`role_id: String` | `Result<bool, String>` | `AccountService::revoke_role_u8token` |
| `set_lazy_load_enabled` | commands/account.rs:308 | `state`、`enabled: bool` | `Result<bool, String>` | `AccountService::set_lazy_load_enabled` |
| `is_lazy_load_enabled` | commands/account.rs:322 | `state` | `Result<bool, String>` | `AccountService::is_lazy_load_enabled` |
| `set_current_role_id` | commands/account.rs:331 | `state`、`role_id: Option<String>` | `Result<bool, String>` | `AccountService::set_current_role_id` |
| `query_role_data` | commands/account.rs:353 | `state`、`role_id`、`api_name`、`paths: Vec<String>` | `Result<serde_json::Value, String>` | `AccountService::query_role_data` |
| `get_attendance` | commands/attendance.rs:60 | `state: State<Arc<Mutex<AccountService>>>`、`role_id: String` | `Result<serde_json::Value, String>` | 本地 `lookup_cred_token`、`AccountService::check_and_refresh_user_cred`、`SklandService::call_skland_api`(GET)、`AvatarCacheService::get_or_download_image`（**终末地**签到，靠 `sk-game-role` 头寻址） |
| `do_attendance` | commands/attendance.rs:182 | `state`、`role_id: String` | `Result<serde_json::Value, String>` | 本地 `lookup_cred_token`、`AccountService::check_and_refresh_user_cred`、`SklandService::call_skland_api`(POST)（**终末地**签到） |
| `get_arknights_player_info` | commands/arknights.rs:24 | `state`、`role_id: String`、`force: Option<bool>` | `Result<serde_json::Value, String>` | `AccountService::get_arknights_player_info` → `resolve_arknights_target`（roleId → userId + bindingUid）+ `arknights_credentials`（按需刷新 cred）→ `ArknightsService::refresh_player_info`（`GET /api/v1/game/player/info?uid=`）。`force=false` 时先用缓存（内存 → `<app_data>/arknights/player_info_{uid}.json`） |
| `get_arknights_cultivate` | commands/arknights.rs:40 | `state`、`role_id: String` | `Result<serde_json::Value, String>` | `AccountService::get_arknights_cultivate` → `ArknightsService::fetch_cultivate`（`GET /api/v1/game/cultivate/player?uid=`）。干员养成 `player/info` 已给，**唯一增量是仓库 `items`** |
| `get_arknights_attendance` | commands/arknights.rs:60 | `state`、`role_id: String` | `Result<serde_json::Value, String>` | `AccountService::get_arknights_attendance` → `ArknightsService::attendance_status`（`GET /api/v1/game/attendance?gameId=1&uid=`）。返回体在原始字段外多三项后端算好的 `hasToday` / `todayIndex` / `tomorrowIndex` |
| `do_batch_attendance` | commands/arknights.rs:118 | `state`、`role_ids: Vec<String>` | `Result<Vec<BatchAttendanceItem>, String>` | **批量签到**：逐个调 `AccountService::do_attendance_for_role`（其内部按角色 `app` 自动分流明日方舟/终末地）。串行执行、每角色独立持锁；单个失败不打断整批，逐条返回 `{roleId, ok, alreadySigned, error}` |
| `do_arknights_attendance` | commands/arknights.rs:81 | `state`、`role_id: String` | `Result<serde_json::Value, String>` | `AccountService::do_arknights_attendance` → `ArknightsService::do_attendance`（`POST /api/v1/game/attendance`，body `{gameId: 1, uid}`）。返回 `ArknightsAttendanceResult`（`awards[]` + `tomorrowAwards[]`，全补好 `resource.icon`）；今天已签到时 `alreadySigned = true` + 空 `awards`，不报错 |
| `get_skland_feed` | commands/feed.rs:56 | `state`、`user_id: String`、`game_id: Option<i32>`、`cate_id: Option<i32>`、`sort: Option<String>`、`page_token: Option<String>`、`page_size: Option<i32>`、`list_id: Option<String>` | `Result<FeedPage, String>` | `AccountService::skland_credentials_for_feed`（按需刷新 cred）→ `FeedService::fetch_feed`（`GET /api/v2/rec/index`）。**一次推荐会话 = 一个 `list_id`**：下拉刷新传 `None` 新生成，翻页必须复用同一个值；`pageToken` 首屏传空串。服务端可能返回多于 `pageSize` 的条目（混入运营内容） |
| `get_skland_video_feed` | commands/feed.rs:92 | `state`、`user_id: String`、`start_id: Option<String>`、`page_size: Option<i32>`、`list_id: Option<String>` | `Result<FeedPage, String>` | `FeedService::fetch_video_feed`（`GET /api/v2/video/rec/index`）。**视频连播流**：游标是 `startId`（**队尾那条的 `item.id`**，首屏传 `None`），会话参数是 **`listId`（驼峰）** —— 与推荐 / 搜索的 `list_id` 不是同一个名。条目额外带 `hotComment` |
| `get_skland_feed_item` | commands/feed.rs:115 | `state`、`user_id: String`、`item_id: String` | `Result<FeedItemDetail, String>` | `FeedService::fetch_item_detail`（`GET /api/v2/item?id=&teenager=0`）。比列表项多 `document`（正文富文本）与 `hotComment` |
| `get_skland_feed_comments` | commands/feed.rs:133 | `state`、`user_id: String`、`item_id: String`、`sort_type: Option<String>`、`page_token: Option<String>`、`page_size: Option<i32>`、`list_id: Option<String>` | `Result<FeedCommentPage, String>` | `FeedService::fetch_comments`（`GET /api/v2/comment/list-by-item?sortType=hot\|new`）。`listId` 同一详情页内翻页必须复用；返回含 `total`。⚠️ `sortType` **只有 `hot` / `new` 可用**，其余值服务端 400（`FeedCommentSort::parse` 未知值回退 hot） |
| `get_skland_feed_comment_replies` | commands/feed.rs:163 | `state`、`user_id: String`、`comment_id: String`、`page_token: Option<String>`、`page_size: Option<i32>`、`list_id: Option<String>` | `Result<FeedReplyPage, String>` | `FeedService::fetch_comment_replies`（`GET /web/v1/comment/list-by-topic?parentId=&parentKind=comment&sortType=3`）。**楼中楼明细**：父评论只带回复计数，明细只有这条**网页版**端点能取到。回包是另一种信封（`meta` / `subMetas`），原样透传给前端解析 |
| `get_skland_feed_games` | commands/feed.rs:187 | `state`、`user_id: String` | `Result<Vec<FeedGameEntry>, String>` | `FeedService::fetch_games`（`GET /api/v1/game`）。返回 6 个游戏 + 首页 Tab（关注/推荐/版区）；推荐流筛选用 `gameId` |
| `get_skland_follow_feed` | commands/feed.rs:395 | `state`、`user_id: String`、`page_token: Option<String>`、`page_size: Option<i32>` | `Result<FeedPage, String>` | `FeedService::fetch_follow_feed`（`GET /api/v2/feed/index`）。**关注流**（我关注的人发的内容）。⚠️ 与推荐流 `rec/index` 是**不同端点**，只有 `pageSize` / `pageToken` 两个参数（**没有** `gameId` / `cateId` / `sortType` / `list_id`）。`pageSize` 上限 **10**（传 11 → `code=10001`）。响应与推荐流逐字段同构，直接复用 `FeedPage` + 瀑布流；⚠️ **没有** `track` 字段 |
| `get_skland_relations` | commands/feed.rs:430 | `state`、`user_id: String`、`kind: Option<i32>`、`page_token: Option<String>`、`page_size: Option<i32>` | `Result<FeedRelationPage, String>` | `FeedService::fetch_relations`（`GET /api/v1/relation/list?kind=&userId=&pageToken=&pageSize=`）。**关注 / 粉丝用户列表**。`kind`：1=我关注的人 / 2=粉丝 / 3=互关。⚠️ 主体 `userId` 是**社区用户 id**（`/api/v1/user` 的 `data.user.id`），**不是** `/web/v1/user` 的 imUid（传错 → `code=10001`）—— 命令内部先用 `SklandService::get_community_user_id` 查一次社区 id。`pageSize` 上限 **10**。`pageToken` 是 base64 串，原样回传 |
| `get_skland_user_center` | commands/feed.rs:206 | `state`、`user_id: String`、`uid: String` | `Result<FeedUserCenter, String>` | `FeedService::fetch_user_center`（`GET /api/v1/user/center?uid=`）。**作者主页**。响应主体在 **`data.userInfo`** 下；`userRts` 的计数全是字符串，发布数字段服务端叫 `pub`（`#[serde(rename)]`）。`uid` 是社区用户 ID，**不是** `share.link` 里的 `imUid` |
| `get_skland_user_items` | commands/feed.rs:224 | `state`、`user_id: String`、`author_id: String`、`page_token: Option<String>`、`page_size: Option<i32>` | `Result<FeedPage, String>` | `FeedService::fetch_user_items`（`GET /api/v2/user/item/list-v2`）。作者作品列表：`pageToken` 是**不透明字符串**（不是 `"2"`），**没有** `list_id`；条目多带 `game` / `cate` 内联引用 |
| `get_skland_search_hot` | commands/feed.rs:253 | `state`、`user_id: String`、`game_id: Option<i32>` | `Result<Vec<FeedHotKeyword>, String>` | `FeedService::fetch_search_hot`（`GET /api/v1/search/hot`）。`game_id` 缺省用 **999 = 全部游戏**（注意推荐流的「全部」是 0）。`icon`：1 普通 / 2 活动专题 |
| `get_skland_search_suggestions` | commands/feed.rs:272 | `state`、`user_id: String`、`keyword: String` | `Result<Vec<String>, String>` | `FeedService::fetch_search_suggestions`（`GET /api/v1/search/suggestion`）。响应是**裸字符串数组**；空关键词直接返回 `[]` 不发请求 |
| `search_skland_feed` | commands/feed.rs:289 | `state`、`user_id: String`、`keyword: String`、`game_id: Option<i32>`、`cate_id: Option<i32>`、`view_kind: Option<i32>`、`page_token: Option<String>`、`page_size: Option<i32>`、`list_id: Option<String>` | `Result<FeedSearchPage, String>` | `FeedService::search_items`（`GET /api/v2/search/item`）。`keyword` 必须百分号编码（编码后即签名输入）；`pageToken` 是 `"2"` `"3"` 这种小整数串；响应多一个 `head` 聚合区 |
| `like_skland_feed_item` | commands/feed.rs:505 | `state`、`user_id: String`、`item_id: String`、`on: bool` | `Result<(), String>` | **写**：`FeedService::set_like`。**显式定向、不是 toggle** —— `on=true` → `POST /api/v1/action/item/like`，`on=false` → `POST /api/v1/action/item/cancel-like`（抓包 `F:\catch1` seq 180/182）。响应只回 `{code:0}` 不含新状态 |
| `collect_skland_feed_item` | commands/feed.rs:523 | `state`、`user_id: String`、`item_id: String`、`on: bool` | `Result<(), String>` | **写**：`FeedService::set_collect`。`on=true` → `POST /api/v1/action/trigger`，`on=false` → `POST /api/v1/action/cancel`，body 都是 `{action:21, objectId}`（seq 183/185） |
| `follow_skland_user` | commands/feed.rs:541 | `state`、`user_id: String`、`target_user_id: String`、`on: bool` | `Result<(), String>` | **写**：`FeedService::set_follow`（`POST /api/v1/relation/change`）。`on=true` → `{kind:1, userId}` 关注，`on=false` → `{kind:2, userId}` 取关（seq 173/178）。**公开可见**，对方会收到通知 |
| `submit_skland_feed_comment` | commands/feed.rs:566 | `state`、`user_id: String`、`item_id: String`、`text: String` | `Result<FeedComment, String>` | **写**：`FeedService::submit_comment`（`POST /api/v2/comment/submit`）。用 `comment_document(text)` 构造富文本块；返回新评论对象 |
| `get_skland_unread_count` | commands/feed.rs:327 | `state`、`user_id: String` | `Result<FeedUnreadCount, String>` | `FeedService::fetch_unread_count`（`GET /api/v1/unread/count`，**无参数**）。计数全是**字符串数字**（模型用 `de_string_or_number`），`total_count()` 求未读总数 —— 首页铃铛角标只用它 |
| `get_skland_unread_latest` | commands/feed.rs:342 | `state`、`user_id: String` | `Result<FeedUnreadCount, String>` | `FeedService::fetch_unread_latest`（`GET /api/v1/unread/latest`）。与 `count` **同构**，但每个分组多带 `latestMessage`；代价相同，所以前端消息中心用这个 |
| `get_skland_notification_activities` | commands/feed.rs:357 | `state`、`user_id: String`、`game_id: Option<i32>`、`page_token: Option<String>`、`page_size: Option<i32>` | `Result<FeedNotificationActivityPage, String>` | `FeedService::fetch_notification_activities`（`GET /api/v1/notification/activity/list`）。活动中心。**`game_id` 缺省时不拼该参数**（= 全部，抓包里「全部」本来就没这个参数）；`pageSize` 上限 **20**（`NOTIFICATION_PAGE_SIZE_MAX`）。`pageToken` 是 base64 JSON，**原样回传**；条目带 `assistant` 运营号（18 泰拉信使公署 / 20 塔卫二勘测局） |
| `get_skland_collected_items` | commands/feed.rs:390 | `state`、`user_id: String`、`page_token: Option<String>`、`page_size: Option<i32>` | `Result<FeedPage, String>` | `FeedService::fetch_collected_items`（`GET /api/v2/action/list?action=21&subjectId=<uid>`）。**我的收藏**。响应与 `rec/index` 完全同构，直接复用 `FeedPage` + 瀑布流；`pageSize` 保守 **10**（`COLLECTION_PAGE_SIZE_MAX`） |
| `get_skland_user_volumes` | commands/feed.rs:413 | `state`、`user_id: String`、`author_id: String`、`page_token: Option<String>`、`page_size: Option<i32>` | `Result<FeedVolumePage, String>` | `FeedService::fetch_user_volumes`（`GET /api/v2/item/volume/list?userId=`）。某人（作者主页）的**合集列表**；`pageSize` 上限 **20**。`volume.Snapshots` 是**大写 S**（`#[serde(rename)]`） |
| `get_skland_volume_info` | commands/feed.rs:437 | `state`、`user_id: String`、`volume_id: String` | `Result<FeedVolumeDetail, String>` | `FeedService::fetch_volume_info`（`GET /api/v2/item/volume/info?id=`）。**无 `list`/`pageToken` 包装**，`data` 顶层直接是 `{volume, user, volumeRts, volumeRel, topItems}` |
| `get_skland_volume_items` | commands/feed.rs:452 | `state`、`user_id: String`、`volume_id: String`、`page_token: Option<String>`、`page_size: Option<i32>` | `Result<FeedPage, String>` | `FeedService::fetch_volume_items`（`GET /api/v2/item/volume/items?volumeId=&sortType=1&getAll=false`）。合集内条目，与 `rec/index` 同构；`pageSize` 上限 **20** |
| `collect_skland_volume` | commands/feed.rs:477 | `state`、`user_id: String`、`volume_id: String`、`on: bool` | `Result<(), String>` | **写**：`FeedService::set_volume_collect`。`on=true` → `POST /api/v1/action/trigger`，`on=false` → `POST /api/v1/action/cancel`，body 都是 **`{action:41, objectId}`**。⚠️ **`41` 是收藏合集，`21` 是收藏内容** —— 混用不报错，只会悄悄收藏错对象 |
| `capture_start` | commands/capture.rs:3 | 无 | `Result<CaptureStatus, String>` | `utils::capture::start` |
| `capture_stop` | commands/capture.rs:8 | 无 | `Result<CaptureStatus, String>` | `utils::capture::stop` |
| `capture_status` | commands/capture.rs:13 | 无 | `Result<CaptureStatus, String>` | `utils::capture::status` |
| `capture_list_sessions` | commands/capture.rs:18 | 无 | `Result<Vec<CaptureSessionMeta>, String>` | `utils::capture::list_sessions` |
| `capture_read_entries` | commands/capture.rs:23 | `id: String`、`offset: u64`、`limit: u64` | `Result<CapturePage, String>` | `utils::capture::read_entries` |
| `capture_delete_session` | commands/capture.rs:32 | `id: String` | `Result<(), String>` | `utils::capture::delete_session` |
| `capture_dir` | commands/capture.rs:37 | 无 | `Result<String, String>` | `utils::capture::capture_root` + `fs::create_dir_all` |
| `get_card_settings` | commands/card_config.rs:9 | `state`、`card_id: String` | `Result<Value, String>` | `ConfigService::get("card_settings.{card_id}")` |
| `save_card_settings` | commands/card_config.rs:26 | `state`、`card_id: String`、`settings: Value` | `Result<bool, String>` | `ConfigService::get` + 对象浅合并 + `ConfigService::set` |
| `remove_card_settings` | commands/card_config.rs:66 | `state`、`card_id: String` | `Result<bool, String>` | `ConfigService::remove("card_settings.{card_id}")` |
| `capture_screen` | commands/color_picker.rs:36 | `window: WebviewWindow` | `Result<ScreenCapture, String>` | Windows：`window` 控制 + GDI 截屏；非 Windows：返回仅支持 Windows 的错误 |
| `finish_screen_pick` | commands/color_picker.rs:56 | `window: WebviewWindow` | `()`（无返回） | Windows：退出全屏并聚焦；非 Windows：空实现 |
| `get_config` | commands/config.rs:9 | `state: State<Arc<Mutex<ConfigService>>>`、`key: String` | `Option<Value>` | `ConfigService::get` |
| `get_game_launch_command` | commands/startup.rs:301 | `config_service: State<Arc<Mutex<ConfigService>>>`、`game: Option<String>` | `Result<String, String>` | 校验/更新 `main_exe_path` 并返回含 `--silent --launch-game` 的带引号命令 |
| `set_config` | commands/config.rs:47 | `state`、`key: String`、`value: Value` | `Result<(), String>` | **拒绝写机密键**（`secret_registry::has_secret_fields`）；否则 `ConfigService::set`；当 `key == "proxy_config"` 时额外 `utils::http_client::set_global_proxy_config(Some(value))`（后续 HTTP 请求即时生效） |
| `remove_config` | commands/config.rs:64 | `state`、`key: String` | `bool` | `ConfigService::remove`（同时清理凭据库条目） |
| `get_all_configs` | commands/config.rs:71 | `state` | `HashMap<String, Value>` | `ConfigService::get_all_public` —— **机密字段被逐字段剔除**，不含凭据 |
| `get_secret_storage_status` | commands/config.rs:82 | `state` | `Result<SecretStorageStatus, String>` | `ConfigService::secret_backend` + `secrets_degraded` → `{backend, degraded}` |
| `get_proxy_config` | commands/config.rs:17 | `state` | `Option<Value>` | `ConfigService::get_proxy_config`；前端未直接调用（改用 `get_proxy_settings`） |
| `set_proxy_config` | commands/config.rs:24 | `state`、`config: Value` | `Result<(), String>` | `ConfigService::set_proxy_config` + 刷新全局代理缓存；前端未直接调用（改用 `save_proxy_settings`） |
| `remove_proxy_config` | commands/config.rs:38 | `state` | `Result<bool, String>` | `ConfigService::remove_proxy_config` 并把全局代理缓存置空；前端未直接调用（改用 `clear_proxy_settings`） |
| `get_proxy_settings` | commands/proxy.rs:56 | `state: State<Arc<Mutex<ConfigService>>>` | `Value` | `ConfigService::get_proxy_config`，缺省返回空配置 `{enabled:false,type:"http",host:"",port:8080,username:"",password:""}` |
| `save_proxy_settings` | commands/proxy.rs:66 | `state`、`config: Value` | `Result<Value, String>` | `ConfigService::set_proxy_config` + `utils::http_client::set_global_proxy_config(Some(config))`，返回保存后的配置 |
| `clear_proxy_settings` | commands/proxy.rs:80 | `state` | `bool` | `ConfigService::remove_proxy_config` + 全局代理缓存置空 |
| `read_system_proxy` | commands/proxy.rs:14 | 无 | `SystemProxyInfo` | `utils::proxy::read_system_proxy`：Windows 读 `HKCU\...\Internet Settings`（`ProxyEnable`/`ProxyServer`/`AutoConfigURL`），失败回退 `HTTP(S)_PROXY`/`ALL_PROXY` 环境变量 |
| `test_proxy_connection` | commands/proxy.rs:30 | `state`、`config: Option<Value>`、`url: Option<String>` | `Result<TestConnectionResult, String>` | 取传入配置，缺省回退已保存的 `proxy_config`；`utils::proxy::test_connection`（15s 超时，默认探测 `https://www.gstatic.com/generate_204`，返回 `{status, duration_ms}`） |
| `get_gacha_pool_meta` | commands/gacha.rs:147 | `account_state`、`gacha_state: State<Arc<GachaService>>`、`role_id: String` | `Result<serde_json::Value, String>` | `lookup_role_owner` + `fresh_u8token`、`GachaService::get_pool_meta`。**仅终末地**：对明日方舟角色直接返回 Err（改用 `get_arknights_gacha_categories`） |
| `sync_gacha_records` | commands/gacha.rs:194 | `account_state`、`gacha_state`、`arknights_gacha_state: State<Arc<ArknightsGachaService>>`、`role_id: String` | `Result<serde_json::Value, String>` | `lookup_role_owner` + `fresh_u8token`，然后**按 `owner.is_arknights()` 分流**：明日方舟 → `ArknightsGachaService::sync_records(binding_uid, token)`；终末地 → `GachaService::sync_records(user_id, server_id, token)` |
| `get_saved_gacha_records` | commands/gacha.rs:236 | `account_state`、`gacha_state`、`arknights_gacha_state`、`role_id: String` | `Result<serde_json::Value, String>` | 按游戏分流读档（`ArknightsGachaService::load_records_or_empty(binding_uid)` / `GachaService::load_records_or_empty(user_id, server_id)`），不联网 |
| `sync_weapon_gacha_records` | commands/gacha.rs:275 | `account_state`、`gacha_state`、`role_id: String` | `Result<serde_json::Value, String>` | `lookup_role_owner` + `fresh_u8token`、`GachaService::sync_weapon_records`。**仅终末地**：明日方舟无武器寻访，直接返回空 `GachaSyncResult`（不发请求、不落盘） |
| `get_saved_weapon_gacha_records` | commands/gacha.rs:334 | `account_state`、`gacha_state`、`role_id: String` | `Result<serde_json::Value, String>` | `GachaService::load_weapon_records_or_empty`（不联网）。**仅终末地**：明日方舟返回空 `SavedWeaponGachaData` |
| `get_arknights_gacha_categories` | commands/gacha.rs:395 | `account_state`、`arknights_gacha_state: State<Arc<ArknightsGachaService>>`、`role_id: String` | `Result<serde_json::Value, String>` | `lookup_role_owner` + `fresh_u8token`、`ArknightsGachaService::get_categories`（`GET /api/gacha/cate`）。**仅明日方舟**：对终末地角色返回 Err。空分类列表已被后端转成鉴权错误 |
| `resolve_gacha_avatar_map` | commands/gacha.rs:564 | `account_state`、`gacha_state`、`arknights_gacha_state`、`role_id: String`、**`allow_network: Option<bool>`**（缺省 true；前端切角色时传 false，只读本地） | `Result<serde_json::Value, String>` | 终末地：`GachaService::{load_records_or_empty, load_weapon_records_or_empty, load_avatar_map, save_avatar_map, load_total_catalog, save_total_catalog, total_catalog_is_stale}`、`AccountService::{check_and_refresh_user_cred, query_role_data}`、本地 `resolve_missing_from_catalog`。明日方舟：直接按 CDN 规则拼 `web.hycdn.cn/arknights/game/assets/char/avatar/{charId}.png`，**不联网、不读 wiki_catalog**（属终末地目录，不含明日方舟干员） |
| `get_gacha_record_stats` | commands/gacha.rs:758 | `account_state`、`gacha_state`、`arknights_gacha_state`、`role_id: String` | `Result<serde_json::Value, String>` | 按游戏分流读档后 `GachaService::{group_records_by_pool, count_by_rarity, count_by_char}`（统计函数与游戏无关） |
| `get_endfield_screenshots` | commands/image.rs:71 | 无 | `Result<EndfieldScreenshotGallery, String>` | 枚举当前 Windows 用户 `Pictures/ENDFIELD` 下的常见截图并按修改时间倒序返回 |
| `delete_endfield_screenshot` | commands/image.rs:138 | `file_name: String` | `Result<(), String>` | 校验单文件名、扩展名与规范化目录边界后删除指定截图 |
| `initialize_ocr` | commands/ocr.rs:10 | `app: AppHandle`、`service: State<Arc<OcrService>>`（仅桌面） | `Result<OcrModelInfo, String>` | 按需下载并校验 PP-OCRv5 模型/字典，CPU ONNX Session 初始化后复用 |
| `get_ocr_status` | commands/ocr.rs:26 | `service: State<Arc<OcrService>>`（仅桌面） | `Result<OcrStatus, String>` | 返回模型下载/初始化状态 |
| `get_ocr_model_info` | commands/ocr.rs:37 | `service: State<Arc<OcrService>>`（仅桌面） | `Result<OcrModelInfo, String>` | 返回模型版本、来源、哈希、大小与 ONNX Runtime 信息 |
| `recognize_endfield_screenshot` | commands/ocr.rs:48 | `app: AppHandle`、`service`、`file_name: String` | `Result<ScreenshotOcrRecognition, String>` | 校验截图文件名和目录边界，在后台线程识别本地文件并返回 UID/昵称/置信度 |
| `read_image_file` | commands/image.rs:177 | `path: String` | `Result<tauri::ipc::Response, String>`（原始字节） | `fs::read` |
| `get_image_cache_dir` | commands/image.rs:185 | 无 | `Result<String, String>` | `utils::paths::image_cache_dir` |
| `download_image` | commands/image.rs:198 | `url: String`、`cache_dir: String`、`sub_dir: String` | `Result<String, String>` | `resolve_url_subdir`/`all_sub_dir_names`、本地 `extract_filename_from_url`、`capture::send`（reqwest GET，带 Referer） |
| `get_backgrounds_dir` | commands/image.rs:313 | 无 | `Result<String, String>` | `utils::paths::backgrounds_dir` |
| `save_background_image` | commands/image.rs:324 | `data: String`（base64/dataURL） | `Result<String, String>` | `paths::backgrounds_dir`、清空目录、`base64` 解码、写 `bg.webp` |
| `delete_background_image` | commands/image.rs:362 | 无 | `Result<(), String>` | `paths::backgrounds_dir` + 删除目录下全部文件 |
| `launcher_get_process_read_bytes` | commands/launcher.rs:47 | 无 | `Result<u64, String>` | Win32 `GetProcessIoCounters`（非 Windows 返回 0） |
| `launcher_check_status` | commands/launcher.rs:65 | `service: State<Arc<GameLauncherService>>`、`channel: String`、`install_path: String` | `Result<GameStatus, String>` | 本地 `parse_channel`、`GameLauncherService::check_status`；只读命令，下载期间不再排队等锁 |
| `launcher_install_or_update` | commands/launcher.rs:86 | `app: AppHandle`、`service`、`channel`、`install_path`、`max_concurrent: Option<usize>`（默认 8）、`resume: Option<bool>`（默认 true） | `Result<LauncherResult, String>` | `GameLauncherService::install_or_update`，按线程数并发下载、可断点续传，进度回调 emit `launcher-progress` |
| `launcher_verify_and_repair` | commands/launcher.rs:150 | `app`、`service`、`channel`、`install_path`、`max_concurrent: Option<usize>`、`quick: Option<bool>`、`resume: Option<bool>`（默认 true） | `Result<LauncherResult, String>` | `GameLauncherService::verify_and_repair`，emit `launcher-progress`；失败时额外发出 `error` 终态事件 |
| `launcher_get_remote_version` | commands/launcher.rs:210 | `service`、`channel` | `Result<RemotePackage, String>` | `GameLauncherService::get_latest_package` |
| `launcher_preload_download` | commands/launcher.rs:221 | `app`、`service`、`channel`、`install_path`、`max_concurrent: Option<usize>`（默认 8）、`resume: Option<bool>`（默认 true） | `Result<LauncherResult, String>` | `GameLauncherService::preload_download`（独立预下载传入 `None`，由服务获取包信息），emit `launcher-progress` |
| `launcher_install_preload` | commands/launcher.rs:266 | `app`、`service`、`channel`、`install_path`、`max_concurrent: Option<usize>`（默认 8）、`resume: Option<bool>`（默认 true） | `Result<LauncherResult, String>` | `GameLauncherService::install_preload`：校验并下载分卷、解密安装，emit `launcher-progress`；前端安装成功后另行触发快速校验 |
| `launcher_get_payload_state` | commands/launcher.rs:310 | `service`、`channel` | `Result<Option<PayloadState>, String>` | `GameLauncherService::get_payload_state` |
| `launcher_cancel_download` | commands/launcher.rs:321 | `install_path: Option<String>` | `Result<(), String>` | 带非空路径时先 `request_cancel_cleanup`（记录删除意图）再 `cancel_download`/`cleanup_staging_files`；不带路径仅置取消标志、保留缓存 |
| `launcher_has_download_cache` | commands/launcher.rs:340 | `install_path: String` | `Result<bool, String>` | `game_launcher_service::has_download_cache` |
| `launcher_reset_download_cancel` | commands/launcher.rs:348 | 无 | `Result<(), String>` | `game_launcher_service::reset_download_cancel` |
| `launcher_cancel_switch` | commands/launcher.rs:354 | 无 | `Result<(), String>` | `game_launcher_service::cancel_switch` |
| `launcher_cancel_all` | commands/launcher.rs:360 | 无 | `Result<(), String>` | `game_launcher_service::cancel_download` + `cancel_switch` |
| `launcher_decrypt_file` | commands/launcher.rs:367 | `file_path: String` | `Result<String, String>` | `utils::hg_crypto::decrypt_file_to_string` |
| `launcher_get_banners` | commands/launcher.rs:373 | `service`、`channel` | `Result<Vec<BannerItem>, String>` | `GameLauncherService::get_banners` |
| `launcher_get_announcements` | commands/launcher.rs:384 | `service`、`channel` | `Result<Vec<AnnouncementItem>, String>` | `GameLauncherService::get_announcements` |
| `launcher_get_notice_content` | commands/launcher.rs:395 | `service`、`channel` | `Result<LauncherNoticeContent, String>` | `GameLauncherService::get_notice_content`（Banner + 公告 + 右侧栏 `sidebars` 合并内容） |
| `launcher_get_background_image` | commands/launcher.rs:406 | `service`、`channel` | `Result<Option<BackgroundMedia>, String>` | `GameLauncherService::get_background_image` |
| `launcher_start_game` | commands/launcher.rs:461 | `config_service: State<Arc<StdMutex<ConfigService>>>`、`install_path: String`、`channel: String`、`dx11: Option<bool>`（省略时读配置 `launcher_dx11`，默认 false） | `Result<LauncherResult, String>` | `parse_channel`、`process::terminate_processes`（原生快照清理同名残留）、`official_launcher::launch_via_official_parent`（已提权时本进程直接伪造官方父进程；否则提权 helper）/ 回退 `direct_launch` → `shell_execute_game`；DX11 开启时给游戏参数追加 `-force-d3d11`；Steam 启动且应用未提权时在 `warning` 返回 `overlay_unavailable` |
| `launcher_browse_folder` | commands/launcher.rs:658 | 无 | `Result<Option<String>, String>` | 桌面：`rfd::FileDialog::pick_folder`；**移动端按 `#[cfg(not(desktop))]` 返回「Folder selection is not available on this platform」**（`rfd` 只在桌面目标编译） |
| `launcher_get_disk_space` | commands/launcher.rs:675 | `path: String` | `Result<DiskSpace, String>` | 调用 `powershell Get-PSDrive` 子进程解析 used/free |
| `launcher_scan_install_dir` | commands/launcher.rs:734 | `service`、`channel`、`install_path` | `Result<FileScanResult, String>` | `GameLauncherService::scan_install_dir` |
| `launcher_detect_channel` | commands/launcher.rs:770 | `install_path: String` | `Result<Option<String>, String>` | 按游戏分派：终末地用特征 DLL（hgsdk.dll / PCGameSDK.dll / gfsdk.dll 等），明日方舟读 `config.ini` 的 `channel`；纯本地不联网 |
| `launcher_check_executable` | commands/launcher.rs:845 | `install_path: String`、`channel: String` | `Result<bool, String>` | `parse_channel` + `GameChannel::executable_name` + `Path::exists` |
| `launcher_check_game_running` | commands/launcher.rs:853 | `channel: String` | `Result<bool, String>` | `parse_channel` + `utils::process::is_process_running`（同名进程需有顶层窗口或在 90 秒启动宽限内，排除无窗口挂起残留）；游戏面板每 3 秒轮询 |
| `launcher_get_game_playtime` | commands/launcher.rs:1082 | `game: Option<String>` | `GamePlaytime`（同步返回） | `utils::game_playtime::snapshot`（按游戏：累计总时长 + 实时会话 + 运行态，两游戏各计各的） |
| `launcher_kill_game` | commands/launcher.rs:873 | `channel: String` | `Result<bool, String>`（失败为 `<token>: <detail>`） | `spawn_blocking` + `process::exists_once`（单次快照预检）→ `official_launcher::kill_game_process`：就地 `process::terminate_processes`（原生快照 + `TerminateProcess`，含子进程树），`AccessDenied`/`StillRunning` 才 runas 重启自身跑 `--endfield-kill-helper`（提权终止） |
| `launcher_switch_channel` | commands/launcher.rs:912 | `service`、`from_channel`、`to_channel`、`install_path`、`app: AppHandle` | `Result<String, String>` | `GameLauncherService::switch_channel` |
| `get_backend_logs` | commands/logs.rs:4 | 无 | `Vec<LogEntry>` | `utils::logger::get_logger().get_recent_logs()` |
| `set_log_level` | commands/logs.rs:11 | `level: String`（`"debug"｜"info"｜"warn"｜"error"`） | `Result<(), String>` | `LogLevel::parse` → `utils::logger::set_log_level`（运行时切换，持久化由前端 `set_config` 负责） |
| `get_log_dir` | commands/diagnostics.rs:7 | 无 | `Result<String, String>` | `utils::paths::log_dir()` |
| `export_diagnostics` | commands/diagnostics.rs:15 | `app: AppHandle`、`frontend_logs: Vec<FrontendLogEntry>`、`context: Option<String>` | `Result<String, String>` | `utils::diagnostics::export` |
| `get_pending_crash_reports` | commands/diagnostics.rs:25 | 无 | `Vec<CrashReportInfo>` | `utils::crash::pending_reports` |
| `ack_crash_reports` | commands/diagnostics.rs:31 | `paths: Vec<String>` | `Result<(), String>` | `utils::crash::acknowledge` |
| `get_api_health` | commands/diagnostics.rs:37 | 无 | `ApiHealthSnapshot` | `utils::api_health::snapshot` |
| `reset_api_health` | commands/diagnostics.rs:43 | 无 | `()` | `utils::api_health::reset` |
| `get_tray_user_info` | commands/tray.rs:8 | `config_service: State<Arc<Mutex<ConfigService>>>` | `Result<TrayUserInfo, String>` | `ConfigService::get::<TrayUserInfo>("tray_user_info")` |
| `steam_shortcut_defaults` | commands/startup.rs:324 | `config_service: State<Arc<Mutex<ConfigService>>>`、`game: Option<String>` | `Result<SteamShortcutDefaults, String>` | Steam 弹窗默认值：名字、从 `Endfield.exe` 提取的 `.ico`、DX11、上次勾选的两项 Overlay 选项、开始菜单 Steam 快捷方式数量、当前是否已提权 |
| `pick_steam_icon` | commands/startup.rs:267 | 无 | `Result<Option<String>, String>` | 桌面：`rfd` 选择 `ico`/`png`/`exe`，取消返回 `None`；**移动端 stub（`cfg(not(desktop))`）返回"File selection is not available on this platform"** |
| `pick_steam_icon_source` | commands/startup.rs:277 | 无 | `Result<Option<String>, String>` | 桌面：`rfd` 选择用于提取图标的 exe，取消返回 `None`；**移动端 stub 同上** |
| `extract_steam_icon` | commands/startup.rs:289 | `exe_path: String` | `Result<String, String>` | `utils::game_icon::extract_icon` 重新组装 `RT_GROUP_ICON` 为 `.ico`，写出到应用数据目录并返回路径 |
| `create_game_shortcut` | commands/startup.rs:405 | `config_service: State<Arc<Mutex<ConfigService>>>`、`dx11: Option<bool>`、`game: Option<String>` | `Result<Option<String>, String>` | 用户通过 `rfd` 选择 `.lnk` 路径；PowerShell COM 创建快捷方式，启动参数按开关包含 `--dx11`，返回路径；取消选择返回 `None` |
| `add_steam_shortcut` | commands/startup.rs:480 | `config_service: State<Arc<Mutex<ConfigService>>>`、`options: SteamShortcutOptions`（含 `game`） | `Result<AddSteamShortcutResult, String>` | 允许 Steam 运行中写入：`utils::steam::add_shortcut` 按名字 upsert 当前账户 `userdata/<id>/config/shortcuts.vdf`；按勾选创建管理员 Steam 快捷方式（用户选路径）并提升开始菜单 Steam 快捷方式；返回 vdf 路径与新建/提升结果；非 Windows 返回 `Err` |
| `repair_steam_playtime` | commands/startup.rs:382 | `config_service: State<Arc<Mutex<ConfigService>>>`、`game: Option<String>` | `Result<Vec<SteamPlaytimeFix>, String>` | `ensure_main_exe_path` 取主程序 exe，配合 `steam_shortcut_name`（及默认名回退）算 `utils::steam::shortcut_app_id`，再调 `utils::steam::repair_shortcut_playtime` 把 `localconfig.vdf` 有符号 appid 键里的 `Playtime` 同步进无符号键；**Steam 运行中直接报错**（退出时会被内存数据覆盖），写盘前滚动 `.vdf.bak`；非 Windows 返回 `Err` |
| `set_tray_user` | commands/tray.rs:19 | `app: AppHandle`、`config_service`、`role_id: String` | `Result<(), String>` | `ConfigService::set("tray_user_info", …)`、`tray::update_tray_menu` |
| `update_tray_user_data` | commands/tray.rs:45 | `app`、`config_service`、`user_info: TrayUserInfo`（前端由 `src/utils/trayService.ts` 组装，含 `accountLevel`） | `Result<(), String>` | `ConfigService::set("tray_user_info", …)`、`tray::update_tray_menu` |
| `show_tray_panel` | commands/tray.rs:66 | `app: AppHandle` | `Result<(), String>` | `tray::show_tray_panel` |
| `hide_tray_panel` | commands/tray.rs:72 | `app: AppHandle` | `Result<(), String>` | `tray::hide_tray_panel` |
| `show_main_window` | commands/tray.rs:78 | `app: AppHandle` | `Result<(), String>` | `tray::show_main_window_focus` + `tray::hide_tray_panel` |
| `app_quit` | commands/tray.rs:87 | `app: AppHandle` | `()`（无返回） | `app.exit(0)` |
| `tray_available` | commands/tray.rs:96 | 无 | `bool` | `crate::tray::is_tray_available()`：Windows/macOS 恒 true；Linux 仅在托盘构建成功且会话总线存在 `org.kde.StatusNotifierWatcher` 时为 true |
| `write_file` | commands/updater.rs:150 | `path: String`、`data: Vec<u8>` | `Result<(), String>` | `fs::create_dir_all(parent)` + `fs::write` |
| `get_temp_dir` | commands/updater.rs:161 | 无 | `Result<String, String>` | `std::env::temp_dir` |
| `fetch_url` | commands/updater.rs:203 | `url: String` | `Result<String, String>` | `capture::send`（reqwest GET）→ `resp.text()` |
| `cancel_download` | commands/updater.rs:217 | 无 | `()`（无返回） | 模块级 `DOWNLOAD_CANCELLED` AtomicBool 置 true，`install_update_endpoint` 下载循环中检查并取消 |
| `reset_download_cancel` | commands/updater.rs:223 | 无 | `()`（无返回） | `DOWNLOAD_CANCELLED` 置 false，`install_update_endpoint` 启动前复位 |
| `download_file` | commands/updater.rs:231 | `app: AppHandle`、`url: String`、`path: String` | `Result<u64, String>` | `capture::send_stream` 流式下载，每 256KB emit `download-progress` |
| `download_android_apk` | commands/updater.rs:348 | `app: AppHandle`、`url: String` | `Result<String, String>` | Android：只接受本仓库 GitHub Release 与镜像 `updates.msk-network.cn/{stable,preview}/` 的 HTTPS APK，下载到应用私有缓存并支持取消；桌面/iOS 返回不支持错误 |
| `get_android_abi` | commands/updater.rs:300 | 无 | `Option<String>` | Android：返回本安装包的 ABI（`arm64-v8a`/`x86_64`/…，由 `std::env::consts::ARCH` 映射）；其他平台返回 `None`。供前端按 ABI 选择拆分 APK |
| `check_update_endpoint` | commands/updater.rs:58 | `app: AppHandle`、`endpoint: String` | `Result<Option<UpdateEndpointInfo>, String>` | 桌面：限定镜像/GitHub 清单，使用 updater 检查本机平台与版本；**移动端按 `#[cfg(not(desktop))]` 返回"Application updates are not available on this platform"**（updater 插件只在桌面编译）。`install_update_endpoint` 同此规则 |
| `install_update_endpoint` | commands/updater.rs | `app: AppHandle`、`endpoint: String` | `Result<(), String>` | 限定端点后**8 片并行**下载到 temp 文件（`UPDATE_SLICE_COUNT`，不支持 Range 时回退单连接），分片内检查 `DOWNLOAD_CANCELLED` 取消标志并删除半成品，完成后用 `update.install()` 验签安装；进度由 250ms 轮询任务统一 emit `download-progress` |
| `run_installer` | commands/updater.rs:260/280 | `app: AppHandle`、`path: String` | `Result<(), String>` | Windows：静默启动 NSIS 安装器并退出应用；非 Windows：返回不支持错误 |
| `minimize_window` | commands/window.rs:33 | `app: AppHandle<R>` | `()`（无返回） | `app.get_window("main")` → `window.minimize()` |
| `toggle_maximize_window` | commands/window.rs:40 | `app: AppHandle<R>` | `()`（无返回） | `is_maximized` → `maximize()` / `unmaximize()` |
| `close_window` | commands/window.rs:51 | `app: AppHandle<R>` | `()`（无返回） | `window.close()` |
| `minimize_to_tray` | commands/window.rs:58 | `app: AppHandle<R>` | `Result<(), String>` | 托盘可用 → `window.hide()`；托盘不可用（`tray::is_tray_available()` 为 false）→ `app.exit(0)`，避免窗口隐藏后用户无法恢复 |
| `save_tab_snapshot` | commands/window.rs:80/102 | `app: AppHandle<R>`、`tab_id: String`、`x/y/width/height: u32` | `Result<String, String>` | Windows：PrintWindow 截主窗口客户区 → 裁切 → PNG 存 `snapshots/<tab_id>-<ts>.png`（同 tab 旧文件清理），返回路径；非 Windows 返回不支持 |
| `delete_tab_snapshot` | commands/window.rs:115 | `tab_id: String` | `Result<(), String>` | 删除该标签页的全部快照文件 |
| `get_system_snapshot` | commands/system_resource.rs:9 | `state: State<Arc<Mutex<SystemResourceService>>>` | `Result<SystemSnapshot, String>` | `SystemResourceService::snapshot`（`spawn_blocking`；sysinfo + nvidia-smi） |
| `cloud_get_config` | commands/cloud.rs:15 | `state` | `serde_json::Value` | `CloudService::get_config_payload`（服务地址、默认地址、本地会话状态） |
| `cloud_set_base_url` | commands/cloud.rs:21 | `state`、`base_url: String` | `Result<serde_json::Value, String>` | `CloudService::set_base_url`（地址变化时清除旧会话） |
| `cloud_health` | commands/cloud.rs:30 | `state`、`base_url: Option<String>` | `Result<serde_json::Value, String>` | `CloudService::health`（可先测临时地址） |
| `cloud_register` | commands/cloud.rs:39 | `state`、`email`、`password`、`display_name?`、`turnstile_token?` | `Result<serde_json::Value, String>` | `CloudService::register` |
| `cloud_login` | commands/cloud.rs:59 | `state`、`email`、`password`、`turnstile_token?` | `Result<serde_json::Value, String>` | `CloudService::login` |
| `cloud_logout` | commands/cloud.rs:73 | `state` | `Result<serde_json::Value, String>` | `CloudService::logout`（忽略服务端失败并清本地会话） |
| `cloud_me` | commands/cloud.rs:79 | `state` | `Result<serde_json::Value, String>` | `CloudService::me` |
| `cloud_get_session_token` | commands/cloud.rs:85 | `state` | `Option<String>` | `CloudService::session_token`（同步返回当前会话令牌，未登录为 null；供内置浏览器注入云端网页登录态） |
| `cloud_update_me` | commands/cloud.rs:91 | `state`、`display_name?`、`cloud_enabled?` | `Result<serde_json::Value, String>` | `CloudService::update_me` |
| `cloud_upload_avatar` | commands/cloud.rs:105 | `state`、`data_base64: String`、`turnstile_token?` | `Result<serde_json::Value, String>` | `CloudService::upload_avatar`（`PUT /api/v1/me/avatar` multipart，Turnstile `avatar` action） |
| `cloud_remove_avatar` | commands/cloud.rs:122 | `state` | `Result<serde_json::Value, String>` | `CloudService::delete_avatar` |
| `cloud_get_data` | commands/cloud.rs:98 | `state` | `Result<serde_json::Value, String>` | `CloudService::get_data` |
| `cloud_upload_data` | commands/cloud.rs:106 | `state`、`consent: bool`、`consent_version: String`、`auto_sign_role_ids?`、`auto: Option<bool>`（自动上传：回填云端动态凭据、无差异跳过） | `Result<serde_json::Value, String>` | `CloudService::upload_data`（收集本地账户并附带 `X-EndProtocol-Client: endprotocol` 上传） |
| `cloud_delete_data` | commands/cloud.rs:121 | `state` | `Result<serde_json::Value, String>` | `CloudService::delete_data` |
| `cloud_get_overview` | commands/cloud.rs:127 | `state` | `Result<serde_json::Value, String>` | `CloudService::overview` |
| `cloud_list_roles` | commands/cloud.rs:133 | `state`、`limit?`、`offset?`、`game?`、`status?`、`cloud_sign?`、`search?` | `Result<serde_json::Value, String>` | `CloudService::list_roles` |
| `cloud_update_role` | commands/cloud.rs:157 | `state`、`role_key: String`、`cloud_sign: bool` | `Result<serde_json::Value, String>` | `CloudService::update_role` |
| `cloud_sync_status` | commands/cloud.rs:170 | `state` | `Result<serde_json::Value, String>` | `CloudService::sync_status`（比较本地与云端差异，仅供手动检查） |
| `cloud_sync_overwrite_local` | commands/cloud.rs:173 | `state`、`account_service` | `Result<serde_json::Value, String>` | `CloudService::sync_overwrite_local`，随后清空账号缓存 |
| `cloud_list_checkins` | commands/cloud.rs:184 | `state`、`limit?`、`offset?`、`kind?`、`status?` | `Result<serde_json::Value, String>` | `CloudService::list_checkins` |
| `cloud_get_checkin` | commands/cloud.rs:199 | `state`、`run_id: String` | `Result<serde_json::Value, String>` | `CloudService::get_checkin` |
| `cloud_gacha_roles` | commands/cloud.rs:211 | `state` | `Result<serde_json::Value, String>` | `CloudService::gacha_roles`（本地角色 + 云端抽卡摘要） |
| `cloud_gacha_upload` | commands/cloud.rs:217 | `state`、`role_key: String` | `Result<serde_json::Value, String>` | `CloudService::gacha_upload` |
| `cloud_gacha_download` | commands/cloud.rs:226 | `state`、`role_key: String` | `Result<serde_json::Value, String>` | `CloudService::gacha_download` |
| `cloud_gacha_sync` | commands/cloud.rs:238 | `state`、`role_key: String`、`preference: Option<String>`（`"cloud"`/`"local"` 冲突裁决方向） | `Result<serde_json::Value, String>` | `CloudService::gacha_sync`（对比本地与远端并覆盖较旧一方；一侧明显更新时偏好不生效；歧义且无偏好返回 `mode: "conflict"` 且不写入） |
| `browser_go_back` | commands/browser.rs:69 | `app: AppHandle<R>`、`webview_label: String` | `Result<(), String>` | `app.get_webview(label)` → `webview.eval("window.history.back();")` |
| `browser_go_forward` | commands/browser.rs:81 | `app`、`webview_label: String` | `Result<(), String>` | `webview.eval("window.history.forward();")` |
| `browser_reload` | commands/browser.rs:96 | `app`、`webview_label: String` | `Result<(), String>` | `webview.reload()`（重跑初始化脚本并触发 on_page_load） |
| `browser_navigate` | commands/browser.rs:110 | `app`、`webview_label: String`、`url: String` | `Result<(), String>` | `Url::parse` → 校验 http/https → `webview.navigate(url)` |
| `browser_eval` | commands/browser.rs:128 | `app`、`webview_label: String`、`script: String` | `Result<(), String>` | `webview.eval(script)`（登录态注入等一次性脚本；脚本由主 webview 组装） |
| `browser_current_url` | commands/browser.rs:139 | `app`、`webview_label: String` | `Result<String, String>` | `webview.url()` → `to_string()` |
| `browser_set_skland_session` | commands/browser.rs:177 | `app`、`state`、`webview_label: String`、`user_id: String` | `Result<bool, String>` | `skland_credentials_for_feed(user_id)` → `webview.eval("document.cookie = …")` → 轮询 `cookies_for_url` 确认 → `webview.reload()` |

---

## `src-tauri/src/commands/mod.rs`
**职责**：纯模块声明文件，导出 `account`、`arknights`、`attendance`、`browser`、`capture`、`card_config`、`cloud`、`color_picker`、`config`、`diagnostics`、`feed`、`feed_web`、`gacha`、`image`、`launcher`、`logs`、`ocr`、`plugin`、`proxy`、`startup`、`system_resource`、`tray`、`updater`、`window` 共 24 个子模块。无命令定义，无逻辑。

## `src-tauri/src/commands/startup.rs`
**职责**：静默游戏启动命令的配置、命令行文本、Windows `.lnk` 快捷方式，以及 Steam 第三方游戏条目的参数弹窗支撑（默认值、图标提取、写入）。Steam 条目允许在 Steam 运行时写入（写完需重启 Steam 才可见）。
**导出**：`refresh_main_exe_path`（启动初始化辅助函数）、`SteamShortcutOptions`、`SteamShortcutDefaults`、`AddSteamShortcutResult`、Tauri 命令 `get_game_launch_command`、`steam_shortcut_defaults`、`pick_steam_icon`、`pick_steam_icon_source`、`extract_steam_icon`、`create_game_shortcut`、`add_steam_shortcut`。
**按游戏分区**：`LauncherGame`（`endfield` / `arknights`）决定配置键—— 终末地沿用
`launcher_install_path` / `launcher_channel` / `launcher_dx11`，明日方舟用同名 `_arknights` 后缀键；
静默启动参数带 `--game <id>`（缺省 `endfield`，兼容升级前创建的快捷方式），驻守实例据此读对应一组键。

**主要依赖**：`ConfigService`、`rfd::FileDialog`、Windows PowerShell `WScript.Shell` COM、`utils::steam`、`utils::game_icon`、`utils::official_launcher`（`process_is_elevated`）。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `SteamShortcutOptions`（`Serialize`/`Deserialize`） | startup.rs:36 | 弹窗提交值：`name`、`icon_path: Option<String>`、`dx11: Option<bool>`、`create_admin_shortcut`、`elevate_start_menu`（后两项 `#[serde(default)]`） |
| `SteamShortcutDefaults`（`Serialize`） | startup.rs:53 | `steam_shortcut_defaults` 的返回：`name`、`icon_path`、`icon_extracted`、`game_exe_found`、`dx11`、`create_admin_shortcut`、`elevate_start_menu`、`start_menu_shortcut_count`、`is_elevated` |
| `AddSteamShortcutResult`（`Serialize`） | startup.rs:73 | `add_steam_shortcut` 的返回：`shortcuts_path`、`admin_shortcut: Option<String>`、`elevated_start_menu: Vec<String>` |
| `normalize_path` | startup.rs:82 | 剥除 `canonicalize()` 返回的 `\\?\` / `\\?\UNC\` 扩展长度前缀，避开 UNC 的还原为 `\\` |
| `ensure_main_exe_path` | startup.rs:94 | 规范化当前 exe 路径；当配置缺失、无效或已变化时更新 `main_exe_path` |
| `refresh_main_exe_path` | startup.rs:119 | 应用初始化时同步 exe 路径 |
| `launch_args`（`pub(crate)`） | startup.rs:26 | 组合 `--silent --launch-game`，按需追加 `--dx11`；不再支持 `--close-after-launch` |
| `resolve_install` | startup.rs:138 | 读取并校验 `launcher_install_path` / `launcher_channel`（六个渠道全部受理），按渠道返回游戏 exe 路径（`Endfield.exe` / `Arknights.exe`） |
| `default_steam_name` | startup.rs:26 | 未自定义名字时按当前渠道给 Steam 条目默认名：`arknights*` → 「明日方舟」，其余 → 「明日方舟：终末地」 |
| `steam_icon_path` | startup.rs:173 | 图标缓存路径 `%LOCALAPPDATA%\\cn.msk-network.endprotocol\\steam\\<exe 名小写>.ico`（`endfield.ico` / `arknights.ico`） |
| `default_icon` | startup.rs:185 | 从游戏 exe 提取 `.ico`，返回 `(路径, 是否提取成功, 游戏是否存在)`；提取失败回退为 exe 自身路径 |
| `get_game_launch_command` | startup.rs:301 | 返回带引号的当前 exe 路径及 `--silent --launch-game --game <id>`（`game` 缺省为终末地） |
| `steam_shortcut_defaults` | startup.rs:324 | 弹窗默认值：名字缺省按渠道取（见 `default_steam_name`）、图标优先沿用上次保存的自定义图标否则重新提取、DX11 与应用设置同源、两项 Overlay 选项取上次保存值；附带开始菜单 Steam 快捷方式数量与当前进程是否已提权 |
| `pick_steam_icon` | startup.rs:267 | `rfd` 选择图标文件（`ico`/`png`/`exe`），取消返回 `None` |
| `pick_steam_icon_source` | startup.rs:277 | `rfd` 选择用于提取图标的 exe，取消返回 `None` |
| `extract_steam_icon` | startup.rs:289 | 对指定 exe 调用 `utils::game_icon::extract_icon`（图标名按 exe 名派生），返回生成的 `.ico` 路径 |
| `create_game_shortcut` | startup.rs:405 | 读取 `dx11`（缺省读该游戏的 `launcher_dx11`），用户选择保存路径后创建 Windows `.lnk`；exe 缺失时不设置图标；取消返回 `None` |
| `add_steam_shortcut`（async） | startup.rs:480 | 校验名字非空 → `utils::steam::add_shortcut` 写 `shortcuts.vdf`（同名条目更新）→ 回写 `steam_shortcut_name` / `steam_shortcut_icon` / 两个 Overlay 选项 → 按勾选创建管理员 Steam 快捷方式（`rfd` 选保存路径，取消即报错）与提升开始菜单 Steam 快捷方式 |
| `powershell_literal`（私有，仅 Windows） | startup.rs:469 | 单引号转义（`'` → `''`），用于嵌入脚本路径串 |
| `run_powershell`（私有，仅 Windows） | startup.rs:474 | `-EncodedCommand` 执行脚本并收集 stderr/stdout 作为错误详情 |

**备注**：配置文件仍为 `%LOCALAPPDATA%\\cn.msk-network.endprotocol\\app_config.json`；键为 `main_exe_path`、`launcher_install_path`、`launcher_channel`、`launcher_dx11`，以及 Steam 弹窗记忆键 `steam_shortcut_name`、`steam_shortcut_icon`、`steam_create_admin_shortcut`、`steam_elevate_start_menu`。`main_exe_path` 不含 `\\?\` 前缀。`.lnk` 快捷方式目标为主程序 exe，工作目录为 exe 所在目录；`Endfield.exe` 存在时其内嵌图标直接通过 `$shortcut.IconLocation = '<Endfield.exe>,0'` 引用；exe 缺失则不设置图标。Steam 条目的 `Exe` 为主程序 exe、`LaunchOptions` 为静默启动参数，`icon` 为提取出的 `.ico`。**不再检查 `steam.exe` 是否正在运行**——改为成功提示里告知用户需重启 Steam。

---

## `src-tauri/src/commands/account.rs`
**职责**：账号体系的 IPC 门面（376 行 / 23 个命令）。绝大多数是 `AccountService`（`State<Arc<tokio::sync::Mutex<AccountService>>>`）的薄包装；只有 `get_accounts`、`get_selected_account`、`set_selected_account` 在命令层直接读写配置。

### `get_accounts`
- 位置：account.rs:16，`#[tauri::command]`（async）
- 参数：`state: State<'_, Arc<Mutex<AccountService>>>`
- 返回：`Result<Vec<AccountInfo>, String>`
- 逻辑：先取 `AccountService::get_config_service()` 锁配置，遍历所有 `account_token_*` 键提取 user_id，逐个调用 `AccountService::get_cached_accounts(user_id)` 尝试命中内存缓存；若**全部**用户缓存命中且非空则直接返回（`log_debug!` 记录 cache hit）。任一用户未命中则释放锁，改调 `AccountService::get_accounts().await` 走 API 拉全量并回填缓存。
- 配置键：`account_token_*`

### `get_skland_accounts`
- 位置：account.rs:65（async）
- 参数：`state`
- 返回：`Result<Vec<SklandAccountInfo>, String>`
- 逻辑：直连 `AccountService::get_skland_accounts()`，同步返回已绑定的森空岛账号列表，不联网。

### `save_skland_account`
- 位置：account.rs:74（async）
- 参数：`state`、`cred: String`、`token: String`、`user_id: String`
- 返回：`Result<bool, String>`（成功恒为 `true`）
- 逻辑：用户确认绑定后调用 `AccountService::save_skland_account(cred, token, user_id)` 落盘，错误统一 `map_err(|e| e.to_string())`。

### `get_skland_account_roles`
- 位置：account.rs:89（async）
- 参数：`state`、`user_id: String`
- 返回：`Result<AccountLoginResult, String>`
- 逻辑：调用 `AccountService::get_skland_account_roles(user_id)`，拉取该森空岛账号下的游戏角色列表。

### `get_skland_user_info`
- 位置：account.rs:102（async）
- 参数：`state`、`user_id: String`
- 返回：`Result<SklandUserInfo, String>`
- 逻辑：调用 `AccountService::get_skland_user_info(user_id)`，返回昵称、头像、游戏等级/积分等资料。

### `get_skland_user_info_by_cred`
- 位置：account.rs:129（async）
- 参数：`state`、`cred: String`、`token: String`
- 返回：`Result<SklandUserInfo, String>`
- 逻辑：调用 `AccountService::get_skland_user_info_by_cred(cred, token)`，用刚登录得到的凭证直接请求 `GET /web/v1/user`（不读本地配置），供「确认绑定森空岛账户」页展示头像/昵称（此时账户尚未保存）。前端封装：`accountService.getSklandUserInfoByCred`。

### `get_skland_games`
- 位置：account.rs:115（async）
- 参数：`state`、`user_id: String`、`force: Option<bool>`
- 返回：`Result<Vec<SklandGameInfo>, String>`
- 逻辑：以 `force.unwrap_or(false)` 调用 `AccountService::get_skland_games(user_id, force)`；默认读缓存的游戏列表（图标等），`force=true` 才重新请求。

### `add_account`
- 位置：account.rs:143（async）
- 参数：`state`、`login_request: LoginRequest`
- 返回：`Result<AccountLoginResult, String>`
- 逻辑：调用 `AccountService::add_account(login_request)` 完成密码/令牌登录并写入账号配置。

### `logout_account`
- 位置：account.rs:156（async）
- 参数：`state`、`account_id: String`、`keep_device_token: Option<bool>`
- 返回：`Result<bool, String>`
- 逻辑：以 `keep_device_token.unwrap_or(true)` 调用 `AccountService::logout_account`（默认保留设备令牌），返回是否成功。

### `delete_skland_account`
- 位置：account.rs:171（async）
- 参数：`state`、`user_id: String`
- 返回：`Result<bool, String>`（账号不存在时返回 `false`）
- 逻辑：调用 `AccountService::delete_skland_account(&user_id)`。删除 `account_token_{user_id}` 整条配置（`ConfigService::remove` 连带清理凭据库中的 `cred`/`token`/`hytoken`/`device_token`/`phone`），把该账号所有 roleId 从 `account_list` 移除，清内存缓存；若 `selected_account_id` 指向被删账号则改选剩余第一个（没有则置空）。**不联网**，不影响鹰角通行证与游戏账号
- 与 `logout_account` 的区别：后者按 **roleId** 只解绑单个角色、保留父账户

### `batch_logout`
- 位置：account.rs:169（async）
- 参数：`state`、`account_ids: Vec<String>`
- 返回：`Result<bool, String>`
- 逻辑：调用 `AccountService::batch_logout(account_ids)` 批量登出。

### `refresh_accounts`
- 位置：account.rs:179（async）
- 参数：`state`
- 返回：`Result<AccountRefreshResult, String>`
- 逻辑：调用 `AccountService::refresh_accounts()`，强制刷新全部账号数据，返回成功/失败统计。

### `send_verification_code`
- 位置：account.rs:188（async）
- 参数：`state`、`request: SendCodeRequest`
- 返回：`Result<bool, String>`
- 逻辑：调用 `AccountService::send_verification_code(request)` 发送登录验证码。

### `add_account_by_code`
- 位置：account.rs:201（async）
- 参数：`state`、`login_request: CodeLoginRequest`
- 返回：`Result<AccountLoginResult, String>`
- 逻辑：调用 `AccountService::add_account_by_code(login_request)`，用验证码登录并保存账号。

### `gen_scan_login`
- 位置：account.rs:214（async）
- 参数：`state`
- 返回：`Result<ScanLoginInfo, String>`
- 逻辑：调用 `AccountService::gen_scan_login()`，生成扫码登录二维码信息。

### `scan_status`
- 位置：account.rs:223（async）
- 参数：`state`、`scan_id: String`
- 返回：`Result<ScanStatus, String>`
- 逻辑：调用 `AccountService::scan_status(&scan_id)` 轮询扫码结果。

### `add_account_by_scan`
- 位置：account.rs:236（async）
- 参数：`state`、`scan_code: String`、`expected_user_id: Option<String>`
- 返回：`Result<AccountLoginResult, String>`
- 逻辑：调用 `AccountService::add_account_by_scan(scan_code, expected_user_id)`，扫码确认后落账号。`expected_user_id` 非空时（账户不可用后的重新登录）校验授权的森空岛账户是否一致，不一致返回 `errorMessage = "ACCOUNT_MISMATCH:<实际userId>"` 且不保存任何凭证。前端封装：`accountService.addAccountByScan(scanCode, expectedUserId?)`。

### `save_selected_roles`
- 位置：account.rs:250（async）
- 参数：`state`、`cred`、`token`、`user_id`（均 `String`）、`selected_roles: Vec<RoleDisplayInfo>`
- 返回：`Result<Vec<AccountInfo>, String>`
- 逻辑：调用 `AccountService::save_selected_roles(...)` 持久化用户勾选的角色，返回更新后的账号列表。

### `get_selected_account`
- 位置：account.rs:266（async）
- 参数：`state`
- 返回：`Result<Option<String>, String>`
- 逻辑：通过 `service.get_config_service()` 取 `ConfigService::get("selected_account_id")`，返回当前选中账号 ID（可能为 `None`）。
- 配置键：`selected_account_id`

### `set_selected_account`
- 位置：account.rs:277（async）
- 参数：`state`、`account_id: String`
- 返回：`Result<bool, String>`（成功恒 `true`）
- 逻辑：`ConfigService::set("selected_account_id", json!(account_id))` 直接写配置。
- 配置键：`selected_account_id`

### `check_and_refresh_cred`
- 位置：account.rs:295（async）
- 参数：`state`、`user_id: String`
- 返回：`Result<Option<(String, String)>, String>`（新 `(cred, token)`）
- 逻辑：调用 `AccountService::check_and_refresh_user_cred(&user_id)`，检查凭据有效性并在需要时刷新。

### `authorize_role_u8token`
- 位置：account.rs:325（async）
- 参数：`state`、`role_id: String`
- 返回：`Result<RoleU8AuthResult, String>`，`status` ∈ `authorized` / `failed`，另有 `message`
- 逻辑：调用 `AccountService::authorize_role_u8token(&role_id)`。后端用该角色的**渠道绑定 uid** 现换一次令牌做校验（`u8_oauth_token` → `u8_token_by_uid`，令牌用完即弃、**不落盘**），成功则把 `roles[].u8Authorized` 记为 `true`
- 说明：官服与 B 服走同一条链，没有「渠道服不支持」分支，也不需要设备令牌
- 配置键：无独立键（写在 `account_token_{userId}.roles[].u8Authorized`）

### `revoke_role_u8token`
- 位置：account.rs:338（async）
- 参数：`state`、`role_id: String`
- 返回：`Result<bool, String>`（是否确实取消成功）
- 逻辑：调用 `AccountService::revoke_role_u8token(&role_id)`，只移除 `roles[].u8Authorized` 开关 —— 没有凭据需要删除

### `set_lazy_load_enabled`
- 位置：account.rs:308（async）
- 参数：`state`、`enabled: bool`
- 返回：`Result<bool, String>`（成功恒 `true`）
- 逻辑：调用 `AccountService::set_lazy_load_enabled(enabled).await` 切换账号懒加载开关。

### `is_lazy_load_enabled`
- 位置：account.rs:322（async）
- 参数：`state`
- 返回：`Result<bool, String>`
- 逻辑：调用 `AccountService::is_lazy_load_enabled()` 读取懒加载状态。

### `set_current_role_id`
- 位置：account.rs:331（async）
- 参数：`state`、`role_id: Option<String>`
- 返回：`Result<bool, String>`（成功恒 `true`）
- 逻辑：调用 `AccountService::set_current_role_id(role_id).await` 设置当前激活角色（可清空）。

### `query_role_data`
- 位置：account.rs:353（async）
- 参数：`state`、`role_id: String`、`api_name: String`、`paths: Vec<String>`
- 返回：`Result<serde_json::Value, String>`
- 逻辑：调用 `AccountService::query_role_data(&role_id, &api_name, &paths)` 取到 `HashMap<path, value>` 后用 `serde_json::to_value` 转成 JSON 对象（key 为请求路径，缺失路径为 null；空 `paths` 表示返回完整数据）。全过程写 `log_debug!/log_info!/log_error!`。

---

## `src-tauri/src/commands/arknights.rs`
**职责**：《明日方舟》数据命令（88 行 / 4 个命令）。与终末地的 `query_role_data` 平行：终末地按 `roleId + serverId` 走 `/api/v1/game/endfield/card/detail`，明日方舟按**渠道绑定 uid** 走 `/api/v1/game/player/*` 系列。全部以 `role_id` 作入口（前端只认 roleId），由 `AccountService` 内部反查出所属森空岛账户与 `bindingUid`。

> 四个命令都是薄封装：参数校验与「roleId → (userId, bindingUid)」解析、cred 刷新都在 `AccountService`（见 [services_account.md](services_account.md)），网络与解析在 `ArknightsService`（见 [services_others.md](services_others.md)）。
>
> 前端接入现状：`get_arknights_player_info` / `get_arknights_attendance` / `do_arknights_attendance` 已被「账户信息」「账户进度」「签到」三处调用（按角色所属游戏分流）；2026-11 起 `get_arknights_player_info` 另有 `src/utils/arknightsDataService.ts` 封装，供「公开招募」「基地数据」卡片与 `/recruitment` `/building` `/game-data` 页面调用。`get_arknights_cultivate` 仍**没有前端调用方**。

### `get_arknights_player_info`
- 位置：arknights.rs:24（async）
- 参数：`state: State<'_, Arc<Mutex<AccountService>>>`、`role_id: String`、`force: Option<bool>`（默认 `false`）
- 返回：`Result<serde_json::Value, String>`（`ArknightsPlayerInfo` 的 JSON）
- 逻辑：`AccountService::get_arknights_player_info(role_id, force)`。`force=false` 时先读缓存（内存 → `<app_data>/arknights/player_info_{uid}.json`），未命中才联网；联网成功后写缓存并更新头像。返回体包含 `status`（昵称/等级/理智/头像）、`chars[]`（干员养成）、`building`（`hire`/`training` **可能为 null**）、`routine`、`campaign`、`tower`、`recruit`（4 个栏位）、`charInfoMap`，以及 2026-11 新增的章节进度字段（`stageInfoMap`/`activity[]`/`activityInfoMap`/三张信息表/`rogue`/`sandbox`/`bossRush`）与 `dataVersion` 结构版本标记（接口不返回，由 `fetch_player_info` 填充；旧缓存为 0，前端 `arknightsDataService` 据此自动强制刷新一次）。
- 前端调用方：`src/components/cards/account-info/index.tsx`、`src/components/cards/account-progress/index.tsx`（两者先用 `resolveRoleGame(roleId)` 判断游戏，是明日方舟角色才调本命令，否则走终末地的 `query_role_data`）；`src/utils/arknightsDataService.ts`（公开招募/基地数据卡片 + 三个明日方舟页面）。

### `get_arknights_cultivate`
- 位置：arknights.rs:43（async）；参数：`state`、`role_id: String`；返回：`Result<serde_json::Value, String>`
- 逻辑：`ArknightsService::fetch_cultivate` → `GET /api/v1/game/cultivate/player?uid=`。干员养成 `player/info` 已经全给（还多了信赖/皮肤），**这个接口的唯一增量是仓库 `items`**（`count` 是字符串）。
- 前端调用方：无（仓库数据暂未接入界面）。

### `get_arknights_attendance`
- 位置：arknights.rs:60（async）；参数：`state`、`role_id: String`；返回：`Result<serde_json::Value, String>`
- 逻辑：`ArknightsService::attendance_status` → `GET /api/v1/game/attendance?gameId=1&uid=`。返回本月签到日历（30 格）、已签到记录与物品静态表（`resourceInfoMap`，图标由后端按 `resourceId` 补成 `https://web.hycdn.cn/arknights/game/assets/item/{id}.png`）。
- **返回体额外带三项后端计算字段**：`hasToday`（今天是否已签到）、`todayIndex` / `tomorrowIndex`（今日/明日奖励在 `calendar` 里的下标）。
- ⚠️ **返回 {code, message, data, timestamp} 外壳，不是裸 data**。前端两个游戏共用一个解析器 parseAttendanceData，按 json.data.calendar 取值（终末地 get_attendance 直接原样返回森空岛响应）。只回 data 本身 → json.data 为 undefined → 解析 null → 界面「获取签到数据失败」。见 AccountService::arknights_attendance_envelope。
- ⚠️ `calendar` 是**累计 30 格领取轨道，下标与「几号」无关**；判「今天签没签」只能看「有没有 `available && !done` 的格子」。详见 [models.md](models.md) 的 `ArknightsAttendance` 一节。
- 前端调用方：`src/components/cards/attendance/index.tsx`、`src/pages/attendance.tsx`（分流三元 `isArknights ? "get_arknights_attendance" : "get_attendance"`）。`src/utils/attendanceHelpers.ts` 的 `detectSignedToday` 优先用后端 `hasToday`，缺失时才本地按同一规则推。

### `do_batch_attendance`
- 位置：arknights.rs:118（async）；参数：`state`、`role_ids: Vec<String>`；返回：`Result<Vec<BatchAttendanceItem>, String>`
- 逻辑：对 `role_ids` **逐个**调用 `AccountService::do_attendance_for_role`。该方法是唯一的分流点 —— 角色属于明日方舟就走 `POST /api/v1/game/attendance`，属于终末地就走 `/web/v1/game/endfield/attendance`，因此**前端可以把两个游戏的角色混在一起传**。
- 返回值 `BatchAttendanceItem`（`#[serde(rename_all = "camelCase")]`）：`roleId` / `ok` / `alreadySigned` / `error`。
- 设计要点：
  - **串行执行**：森空岛的签名/设备指纹链路对并发敏感，批量场景下稳定性优先于总耗时。
  - **每角色独立持锁**：签到要发网络请求，长时间占着全局 `Arc<Mutex<AccountService>>` 会阻塞整个账户服务。
  - **单点失败不打断**：每个角色独立返回 `ok`/`error`，前端逐行展示，而不是整批报错或静默部分成功。
- 前端调用方：`src/utils/attendanceService.ts` 的 `performBatchAttendance` ← `src/components/cards/attendance/attendance-batch-modal.tsx`（签到页右上角「批量签到」）。
### `do_arknights_attendance`
- 位置：arknights.rs:81（async）；参数：`state`、`role_id: String`；返回：`Result<serde_json::Value, String>`
- 逻辑：`ArknightsService::do_attendance` → `POST /api/v1/game/attendance`，body `{gameId: 1, uid}`。与终末地签到（靠 `sk-game-role` 头、路径 `/web/v1/game/endfield/attendance`）**完全不同**。
- 返回 `{code, message, data}` 外壳（`code` 透传真实业务码 0 / 10001），`data` 为 `ArknightsAttendanceResult`：`code == 0` → `awards[]`（本次奖励）+ `tomorrowAwards[]`（明日奖励，**数组**），两者 `resource.icon` 都已补成 CDN 地址；今天已签到时接口返回 `code=10001`「请勿重复签到」，`call_skland_api` 原样放行，这里折成 `alreadySigned = true` + 空 `awards`。
- 前端调用方：`src/components/cards/attendance/index.tsx`（分流三元 `isArknights ? "do_arknights_attendance" : "do_attendance"`；按 `result.alreadySigned` 区分「今天已签到」与「签到成功」文案）。

---

## `src-tauri/src/commands/attendance.rs`
**职责**：森空岛「签到」功能的 IPC 入口（254 行 / 2 个命令）。命令层自己完成「按 roleId 反查凭据 → 刷新 cred → 直接调用森空岛 HTTP API」的完整链路，而不经过独立的 attendance service。

### 共享辅助函数 `lookup_cred_token`（attendance.rs:12-55，非命令）
遍历全部 `account_token_*` 配置项，在 `roles[]` 中按 `roleId` 精确匹配，返回 `(user_id, server_id, cred, token)`；找不到则返回 `AppError::AuthError`。配置键：`account_token_*`。

### `get_attendance`
- 位置：attendance.rs:60，`#[tauri::command]`（async）
- 参数：`state: State<'_, Arc<Mutex<AccountService>>>`、`role_id: String`
- 返回：`Result<serde_json::Value, String>`
- 逻辑：① 本地 `lookup_cred_token` 找凭据；② `AccountService::check_and_refresh_user_cred(&user_id)` 尝试刷新（失败则回退旧凭据，不中断）；③ `AccountService::skland_service()` → `SklandService::call_skland_api("GET", "/web/v1/game/endfield/attendance", …)`，附带 `sk-game-role: 3_{role_id}_{server_id}` 与 `token` 头；④ 校验响应 `code==0` 否则返回 `Attendance API error: code=…`；⑤ 遍历 `data.resourceInfoMap`，用 `AvatarCacheService::get_or_download_image(url, ImageType::AttendanceIcon)` 把奖励图标下载到本地并把 `icon` 字段替换成 `local_path`。

### `do_attendance`
- 位置：attendance.rs:182（async）
- 参数：`state`、`role_id: String`
- 返回：`Result<serde_json::Value, String>`
- 逻辑：与 `get_attendance` 前三步相同，但以 `POST`（body `json!({})`）请求同一路径执行签到；`code==0` 或 `api_health::is_benign_business_error` 判定为幂等成功（如 `code=10001, message=请勿重复签到！`）时返回 `Ok(json)`，其余业务码返回 `Attendance API error: code=…`。**不**下载奖励图标（与 `get_attendance` 不对称）。

---

## `src-tauri/src/commands/browser.rs`
**职责**：in-app browser 原生子 Webview 的导航能力门面（265 行 / 7 个命令）+ 森空岛网页会话凭证注入。前端 `@tauri-apps/api/webview` 的 `Webview` 类只有生命周期与布局方法（无 `eval`/`navigate`/`reload`/`url`/`onPageLoad`），这些能力只在 Rust 侧 `tauri::Webview` 上存在，故在此以 app command 暴露；页面加载事件则由 `lib.rs` 的 `Builder::on_page_load` 反向桥接成 `browser://page-load` 事件。

### 共享辅助函数 `get_webview`（browser.rs:55-61，非命令）
`app.get_webview(label)` 取子 webview 实例，取不到返回 `webview not found: {label}`。

### `browser_go_back`
- 位置：browser.rs:69（async）；参数：`app: AppHandle<R>`、`webview_label: String`；返回：`Result<(), String>`
- 逻辑：`webview.eval("window.history.back();")`。Rust 侧没有 `back()`，走 eval；在子 webview 内执行的是该页同源 history，不受宿主跨域限制（对应 iframe 方案里静默失败的能力）。

### `browser_go_forward`
- 位置：browser.rs:81（async）；同上，`eval("window.history.forward();")`。

### `browser_reload`
- 位置：browser.rs:96（async）；返回：`Result<(), String>`
- 逻辑：`webview.reload()`。不用 `eval("location.reload()")`：`reload()` 会重跑 Tauri 注入的初始化脚本并照常触发 `on_page_load`，前端 loading 状态才能正确回落。

### `browser_navigate`
- 位置：browser.rs:110（async）；参数：`app`、`webview_label: String`、`url: String`；返回：`Result<(), String>`
- 逻辑：`Url::parse` → **校验 scheme 必须是 http/https**（`WindowConfig.url` 的反序列化会把其它 scheme 当 `CustomProtocol`，而 `Webview::navigate` 只接受 http/https）→ `webview.navigate(url)`。就地导航保留实例与浏览历史，避免销毁重建。

### `browser_current_url`
- 位置：browser.rs:139（async）；返回：`Result<String, String>`
- 逻辑：`webview.url()` → `to_string()`。用于地址栏聚焦时回读真实地址（补 SPA `pushState` 不触发 `on_page_load` 的盲区）。

### `browser_eval`
- 位置：browser.rs:128（async）；参数：`app`、`webview_label: String`、`script: String`；返回：`Result<(), String>`
- 逻辑：`webview.eval(script)`。供「打开站点后注入登录态」这类一次性脚本（`src/stores/inAppBrowser.ts` 的 inject 参数 → `in-app-browser.tsx` 在目标源 page-load 完成后调用）。安全边界与其余 browser 命令相同：只有主 webview（local origin）能调用。

### `browser_set_skland_session`
- 位置：browser.rs:177（async）；参数：`app`、`state: State<'_, Arc<Mutex<AccountService>>>`、`webview_label: String`、`user_id: String`；返回：`Result<bool, String>`（`true` = 写入新值并触发刷新，`false` = jar 里已是同一把凭证、无需刷新）
- 逻辑：`AccountService::skland_credentials_for_feed(user_id)`（browser.rs:187，与 Feed 同一条凭据链路：先按需 `check_and_refresh_user_cred` 用 hytoken 续期，再读 cred/token）取 cred → `js_encode_uri_component(cred)`（browser.rs:252）→ 与 `cookies_for_url(当前 url)` 里的现值比对（相同直接返回 `false`）→ `webview.eval("document.cookie = <JSON 字面量>")`（browser.rs:219，属性为 `domain=.skland.com; path=/; secure; samesite=strict`，**会话级**、不带 expires）→ 轮询 `cookies_for_url` 确认写入（browser.rs:224）→ `webview.reload()`。
- 常量：`SKLAND_CRED_COOKIE = "SK_ADMIN_CRED_KEY"`（browser.rs:41）、`SKLAND_COOKIE_DOMAIN = ".skland.com"`（browser.rs:44）、`SKLAND_INJECT_POLL_TRIES = 8` / `SKLAND_INJECT_POLL_INTERVAL = 200ms`（browser.rs:49-50）。
- **为什么是 admin 键**：森空岛网页 SDK 按 `SK_OAUTH_CRED_KEY` → `SK_ADMIN_CRED_KEY` 顺序取凭证。写正常登录那把（`SK_OAUTH_CRED_KEY`）后站点必定再向鹰角 Passport 做 `inheritSession`；我们给不了 Passport 会话，站点会判定「Passport 未登录但社区有 cred」并调 `/web/v1/user/auth/logout` 清掉这把 cred —— cred 与桌面端共用一把，等于每次开网页就把账号登出、客户端数据接口一起废掉。`SK_ADMIN_CRED_KEY` 是站点自身的免检入口，读到即装进 `cred` 请求头并跳过 Passport。副作用：站点把本次会话当作官方账号会话（`isAdmin` / `isOfficial`，影响头像角标、分享渠道、图片上传上限提示）。
- **为什么必须在页面内写 `document.cookie`（时机由 WebView2 决定）**：原生 `Webview::set_cookie` 只接受「当前页面 host 自己」的 cookie——在 `about:blank`、`tauri.localhost`、`act.skland.com` 三种上下文写 `domain=.skland.com` / `domain=skland.com` 全是**调用返回 Ok 但 cookie 不进 jar**（离线实测：wry 0.58.2 + 独立 profile，同时写一把同属性的哑 cookie 也没进，排除取值/编码因素；改写成 `domain=act.skland.com` 的 host-only cookie 则进得了，证明卡点是 host 边界）。页面内 `document.cookie` 不受这条限制，写出来就是域内 cookie，一次生效覆盖全部森空岛子域（实测注入后 hop 到 www.skland.com，jar 仍带 `SK_ADMIN_CRED_KEY(domain=skland.com)`、页面「登录」入口消失、`localStorage` 出现 `SK_TOKEN_CACHE_KEY`/`SK_TIME_CACHE_KEY`）。所以只能在**首屏落地之后**注入，代价是多一次刷新；同一 profile 内后续打开命中「jar 已是同一把」分支，不再刷新。cookie 读取方向不受此限制，`cookies_for_url` 从任一 webview 都能读任意 origin 的 jar，回读校验才成立。
- **编码与会话级**：站点用 js-cookie 读写（写 `encodeURIComponent`、读 `decodeURIComponent`），cred 必须按同一规则编码，否则站点解出的是错值；`percent_encoding::NON_ALPHANUMERIC` 会把 `-_.!~*'()` 一并编掉，故自带 `js_encode_uri_component`。用会话级 cookie 而非站点正常登录的 14 天：桌面 cred 会轮换，随应用结束才不会让网页留着一把过期旧凭证；每次进入森空岛页面都比对 jar 与当前 cred，不同就覆写并刷新，换账号/过期自愈。
- **写后回读**：`eval` 投递即返回，只能靠轮询 `Webview::cookies_for_url(url)` 判断是否真写进去（WebView2 写失败是静默的，前端只能观察到「页面仍未登录」），8×200ms 内仍读不到就返回错误、不刷新。`cookies_for_url` 在 Windows 上会 pump 消息，因此只能在 **async 命令**里调用（同步命令会死锁，见 tauri 文档）。
- 失败返回可读错误，由前端降级为「不注入直接打开」，不阻塞浏览；非 Windows 平台（wry 无 cookie 写入）同样降级。

**安全边界**：`webview_label` 只能由主 webview（local origin）指定。子 webview 加载的是远程站点，属 remote origin，Tauri ACL 会直接拒绝它调用任何 app command（没有匹配 `remote` context 的 capability），因此远程页面无法用这些命令操纵自身或其它 webview。

---

## `src-tauri/src/commands/capture.rs`
**职责**：网络抓包会话的 IPC 门面（42 行 / 7 个命令），全部是对 `utils::capture` 模块函数的转发，无状态参数。

### `capture_start`
- 位置：capture.rs:3（async）；参数：无；返回：`Result<CaptureStatus, String>`；逻辑：`capture::start()` 启动抓包。

### `capture_stop`
- 位置：capture.rs:8（async）；参数：无；返回：`Result<CaptureStatus, String>`；逻辑：`capture::stop()` 停止抓包。

### `capture_status`
- 位置：capture.rs:13（async）；参数：无；返回：`Result<CaptureStatus, String>`；逻辑：`Ok(capture::status())` 读取当前状态，永不失败。

### `capture_list_sessions`
- 位置：capture.rs:18（async）；参数：无；返回：`Result<Vec<CaptureSessionMeta>, String>`；逻辑：`capture::list_sessions()` 列出历史会话。

### `capture_read_entries`
- 位置：capture.rs:23（async）；参数：`id: String`、`offset: u64`、`limit: u64`；返回：`Result<CapturePage, String>`；逻辑：`capture::read_entries(&id, offset, limit)` 分页读取会话条目。

### `capture_delete_session`
- 位置：capture.rs:32（async）；参数：`id: String`；返回：`Result<(), String>`；逻辑：`capture::delete_session(&id)` 删除会话。

### `capture_dir`
- 位置：capture.rs:37（async）；参数：无；返回：`Result<String, String>`；逻辑：`capture::capture_root()` 取根目录并 `fs::create_dir_all` 确保存在，返回路径字符串。

---

## `src-tauri/src/commands/card_config.rs`
**职责**：桌面卡片个性化配置的增删改（79 行 / 3 个命令），全部经 `AccountService::get_config_service()` 访问配置，键名为 `card_settings.{card_id}`。

### `get_card_settings`
- 位置：card_config.rs:9（async）
- 参数：`state`、`card_id: String`
- 返回：`Result<Value, String>`（缺失时返回空对象 `{}`）
- 逻辑：读取 `card_settings.{card_id}`；不存在时返回 `Value::Object(Map::new())`。

### `save_card_settings`
- 位置：card_config.rs:26（async）
- 参数：`state`、`card_id: String`、`settings: Value`
- 返回：`Result<bool, String>`（成功恒 `true`）
- 逻辑：读取现有 `card_settings.{card_id}`，若双方都是 JSON 对象则做**浅合并**（新值覆盖同名键），否则整体替换；随后 `ConfigService::set` 写回。

### `remove_card_settings`
- 位置：card_config.rs:66（async）
- 参数：`state`、`card_id: String`
- 返回：`Result<bool, String>`
- 逻辑：`ConfigService::remove("card_settings.{card_id}")`，返回是否确实删除。

---

## `src-tauri/src/commands/color_picker.rs`
**职责**：Windows 屏幕取色（吸管）流程的窗口控制与 GDI 截屏；macOS/Linux 使用仅报不支持错误的命令桩，前端不展示屏幕吸管入口。Windows 流程为「最小化 → 截取鼠标所在屏幕 → 还原并全屏 → 前端在全屏覆盖层上取色」。

### 内部结构
- `ScreenCapture`：`width`/`height`/`data`，`data` 为 RGBA 的 base64，序列化为 camelCase。
- `capture_screen`：Windows 下最小化并等待 400ms，执行 `capture_screen_sync()` 后还原并全屏；非 Windows 返回明确错误。
- `finish_screen_pick`：Windows 下退出全屏并聚焦；非 Windows 空实现。
- Windows 专用 `capture_screen_sync()`：Win32 GDI 截屏：`GetCursorPos` → `MonitorFromPoint`/`GetMonitorInfoW` → `GetDC`/`CreateCompatibleDC`/`CreateCompatibleBitmap` → `BitBlt` → `GetDIBits` 取 32 位像素 → BGRA 转 RGBA → base64 编码；每步失败都返回具体错误字符串并释放 GDI 资源。

### `capture_screen`
- 位置：color_picker.rs:28，`#[tauri::command]`（async）
- 参数：`window: WebviewWindow`
- 返回：`Result<ScreenCapture, String>`
- 逻辑：先 `window.minimize()` 并 `sleep(400ms)`（避免截到自身窗口），用 `tauri::async_runtime::spawn_blocking` 在线程池执行 `capture_screen_sync`；**无论成败**随后 `unminimize()` + `set_fullscreen(true)` + `set_focus()` 进入全屏取色态，最后返回截屏结果。

### `finish_screen_pick`
- 位置：color_picker.rs:47，`#[tauri::command]`（同步）
- 参数：`window: WebviewWindow`
- 返回：`()`（无返回值）
- 逻辑：`set_fullscreen(false)` + `set_focus()`，取色完成或取消后退出全屏还原窗口。

---

## `src-tauri/src/commands/config.rs`
**职责**：通用配置 KV 的最薄封装（5 个命令），直接持有 `State<Arc<std::sync::Mutex<ConfigService>>>`（注意是**同步** Mutex，与 account 系列的 tokio Mutex 不同）。**任何**前端都可经 `set_config` 写入任意**非机密**键，是配置的总入口。

### `get_config`
- 位置：config.rs:9（同步）；参数：`state: State<Arc<Mutex<ConfigService>>>`、`key: String`；返回：`Option<Value>`；逻辑：`ConfigService::get(&key)`，锁中毒用 `unwrap()`（会 panic）。⚠️ 该命令可读出机密字段明文（供后端/前端确有需要的场景），目前前端无调用方读机密键。

### `set_config`
- 位置：config.rs:46（同步）；参数：`state`、`key: String`、`value: Value`；返回：`Result<(), String>`；逻辑：**先检查 `secret_registry::has_secret_fields(&key)`，命中则直接返回错误**（拒绝通过通用入口写机密字段）；否则 `ConfigService::set` 并持久化。`key == "proxy_config"` 时额外刷新全局代理缓存。

### `remove_config`
- 位置：config.rs:64（同步）；参数：`state`、`key: String`；返回：`bool`；逻辑：`ConfigService::remove(&key)`，返回是否删除（同时清理凭据库里的对应机密字段）。

### `get_all_configs`
- 位置：config.rs:71（同步）；参数：`state`；返回：`HashMap<String, Value>`；逻辑：`ConfigService::get_all_public()` —— **机密字段被逐字段剔除**（`account_token_*` 只剩 `roles` / `user_info` 等非机密子字段），不含任何凭据。

### `get_secret_storage_status`
- 位置：config.rs:82（同步）；参数：`state`；返回：`Result<SecretStorageStatus, String>`；逻辑：读 `ConfigService::secret_backend()` 与 `secrets_degraded()`，返回 `{ backend, degraded }`。用于设置页展示机密数据的保护等级。

---

## `src-tauri/src/commands/gacha.rs`
**职责**：抽卡（寻访）记录相关 IPC（8 个命令）。命令层承担「凭据反查 + token 刷新 + 游戏分流 + 组装 JSON」的编排，真正的请求与存储由 `GachaService`（终末地，`State<Arc<GachaService>>`）与 `ArknightsGachaService`（明日方舟，`State<Arc<ArknightsGachaService>>`）负责。

> ⚠️ **两个游戏的抽卡 API 完全不同**，命令层是唯一的分流点：`lookup_role_owner`
> 多读一个 `roles[].app` 字段（`RoleOwner.game`），每个命令据此决定走哪条链路。
> 差异明细见 [`services_others.md`](services_others.md) 的 `arknights_gacha_service.rs` 一节。

### 内部结构
- 1-15：导入 + `TOTAL_CATALOG_REFRESH_COOLDOWN` 常量（全量 Wiki 目录刷新冷却 6 小时）。
- 22-52：`RoleOwner` 结构（含 **`game`** 字段与 `is_arknights()`）—— `game` 取自 `roles[].app`，老数据缺字段时兜底 `endfield`。
- 54-115：`lookup_role_owner(config_service, role_id)` —— 遍历 `account_token_*`，按 `roles[].roleId` 匹配，返回 `RoleOwner { user_id, binding_uid, channel_master_id, server_id, authorized, game }`。**不要求授权、不读令牌**。
- 117-142：`fresh_u8token(account_service, owner, role_id)` —— 先检查 `owner.authorized`（未授权直接报错），非致命刷新 cred，再 `AccountService::fetch_role_u8token` **现换令牌**（不缓存、不落盘、失败不回退旧值）。
- 146-190：`get_gacha_pool_meta`（仅终末地）；193-233：`sync_gacha_records`（**分流**）；235-272：`get_saved_gacha_records`（**分流**）。
- 274-331：`sync_weapon_gacha_records`（仅终末地，明日方舟返回空）；333-392：`get_saved_weapon_gacha_records`（同上）。
- 394-437：`get_arknights_gacha_categories`（仅明日方舟）。
- 445-556：`resolve_missing_from_catalog`（私有辅助：从 Wiki 目录按名称补齐头像，见下）。
- 563-741：`resolve_gacha_avatar_map`（本文件最长逻辑，见下；含明日方舟 CDN 直拼分支）。
- 744-757：`arknights_avatar_url`（私有：按 CDN 规则拼明日方舟干员头像）。
- 757-822：`get_gacha_record_stats`（**分流**）。

### `get_gacha_pool_meta`
- 位置：gacha.rs:147（async）
- 参数：`account_state: State<Arc<Mutex<AccountService>>>`、`gacha_state: State<Arc<GachaService>>`、`role_id: String`
- 返回：`Result<serde_json::Value, String>`
- 逻辑：`lookup_role_owner` 定位账号 → **若是明日方舟直接返回 Err**（明日方舟没有 meta，卡池枚举是 `cate` 的分类，走 `get_arknights_gacha_categories`）→ `fresh_u8token` 现换令牌 → `GachaService::get_pool_meta(&u8token, &server_id)` 取卡池 meta → `serde_json::to_value` 返回。配置键：`account_token_*`（`roles[].u8Authorized` / `bindingUid` / `app`）。

### `sync_gacha_records`
- 位置：gacha.rs:194（async）
- 参数：`account_state`、`gacha_state`、`arknights_gacha_state: State<Arc<ArknightsGachaService>>`、`role_id: String`
- 返回：`Result<serde_json::Value, String>`
- 逻辑：`lookup_role_owner` → `fresh_u8token` 现换令牌 → **按 `owner.is_arknights()` 分流**：
  - **明日方舟**：`ArknightsGachaService::sync_records(&owner.binding_uid, &u8token)` —— 按渠道绑定 uid 存盘（接口不吃 `server_id`）
  - **终末地**：`GachaService::sync_records(&owner.user_id, &owner.server_id, &u8token)`
  
  两者都是**增量**同步（从最新读到上次保存的最后一条并合并），返回同形状的 `GachaSyncResult`（前端无需区分）。未授权角色直接报错（提示去账号页授权）。

### `get_saved_gacha_records`
- 位置：gacha.rs:236（async）
- 参数：`account_state`、`gacha_state`、`arknights_gacha_state`、`role_id`
- 返回：`Result<serde_json::Value, String>`
- 逻辑：仅 `lookup_role_owner`（**不读令牌、不刷新、不联网**），按游戏分流读本地记录（`ArknightsGachaService::load_records_or_empty(binding_uid)` / `GachaService::load_records_or_empty(user_id, server_id)`），无记录返回空结构。未授权（甚至刚取消授权）也能看到已同步的记录。

### `sync_weapon_gacha_records`
- 位置：gacha.rs:275（async）
- 参数：`account_state`、`gacha_state`、`role_id`
- 返回：`Result<serde_json::Value, String>`
- 逻辑：**仅终末地**。《明日方舟》没有武器寻访，若是明日方舟角色则**直接返回空 `GachaSyncResult`**（`new_records=0`、`total_records=0`）——不发请求、不落盘、不报错，让前端的「同步全部记录」流程可以无条件复用。终末地则 `fresh_u8token` + `GachaService::sync_weapon_records(...)`。

### `get_saved_weapon_gacha_records`
- 位置：gacha.rs:334（async）
- 参数：`account_state`、`gacha_state`、`role_id`
- 返回：`Result<serde_json::Value, String>`
- 逻辑：**仅终末地**。明日方舟返回空 `SavedWeaponGachaData`（前端据此隐藏「武器」分类）；终末地仅 `lookup_role_owner`（不读令牌、不联网），调 `GachaService::load_weapon_records_or_empty(&user_id, &server_id)`。

### `get_arknights_gacha_categories`
- 位置：gacha.rs:395（async）
- 参数：`account_state`、`arknights_gacha_state: State<Arc<ArknightsGachaService>>`、`role_id: String`
- 返回：`Result<serde_json::Value, String>`（`ArknightsGachaCategory[]`：`{id, name, active?}`）
- 逻辑：**仅明日方舟**（对终末地角色返回 Err）。`lookup_role_owner` → 校验游戏 → `fresh_u8token` → `ArknightsGachaService::get_categories(&u8token)`（`GET /api/gacha/cate`）。
- ⚠️ **空分类列表已在服务层转成 `AuthError`**：明日方舟对任何无效 token 都返回 `code=0` + 空 `data`，若不判空，用户会看到「同步成功、0 条记录」。前端据此提示「令牌失效/不匹配，请重新授权」。`name` 含换行符（`"限定寻访\n庆典"`），前端用 `formatCategoryName` 压成一行。

### `resolve_missing_from_catalog`
- 位置：gacha.rs:292（私有函数）
- 参数：`catalog: &serde_json::Value`、`needed: &HashMap<String,String>`（id → 显示名）、`unresolved: &mut Vec<String>`、`map: &mut HashMap<String,String>`
- 返回：`usize`（本次新解析数量）
- 逻辑：遍历 `data.catalog[].typeSub[].items[]` 建「显示名 → 图标」表。条目类型优先取 `brief.associate.type`（`char`/`weapon`）；新干员/武器在目录中可能仍是**预览条目**（`brief.associate` 为 `null`，`brief.dotType == "label_type_preview"`），此时回退到所属 `typeSub.id`（`"1"` = 干员、`"2"` = 武器）归类，名称回退 `brief.name` → `item.name`，图标取 `brief.cover`。随后仅对 `unresolved` 中仍无映射的 id 按显示名补齐，命中者写入 `map` 并从 `unresolved` 移除。

### `resolve_gacha_avatar_map`
- 位置：gacha.rs:564（async）
- 参数：`account_state`、`gacha_state`、`arknights_gacha_state`、`role_id`、**`allow_network: Option<bool>`**（缺省 `true`）
- 返回：`Result<serde_json::Value, String>`（`{角色/武器 id: 图标 URL}` 映射）
- ⚠️ **`allow_network = false` 时完全不联网**：只用已有的 `gacha_avatar_map.json` + 本地 `total.json` 缓存解析，解析不到的 id 直接不返回（前端退回文字名称）。前端**切换角色、切换分类**都走这条路径 —— 那些只是本地预览，「看一眼记录就拉 3.7 MB `wiki_catalog`」毫无必要。只有用户刚主动同步完的 15 秒窗口内才传 `true`。
- 逻辑（**按游戏分流，两条路完全不同**）：
  - **明日方舟**（`owner.is_arknights()`）：读本地记录，筛 `rarity == 6` 的 `char_id`，直接用 `arknights_avatar_url` 拼
    `https://web.hycdn.cn/arknights/game/assets/char/avatar/{charId}.png` 返回。**不联网、不读 `total.json`、不写 `gacha_avatar_map.json`** —— 因为
    `wiki_catalog`（`/web/v1/wiki/item/catalog`）是**终末地**的目录，里面没有明日方舟干员；
    该 CDN 规则是确定的纯函数（已用真实干员验证 200 + `image/png` + `Access-Control-Allow-Origin: *`）。
  - **终末地**：① 仅 `lookup_role_owner` 定位账号，读本地角色+武器记录，筛出 `rarity == 6` 且 `is_draw()` 的条目，构建 `id → 显示名` 的 `needed` 表；② `GachaService::load_avatar_map()` 读已有映射（文件 `gacha_avatar_map.json`，与 `app_config.json` 同级），算出 `missing`；③ 有缺失时先非致命 `check_and_refresh_user_cred`，再用 `load_total_catalog()` 读本地 `total.json` 缓存并调 `resolve_missing_from_catalog` 解析；④ 若仍有未解析 id 且（缓存缺失或已过 `TOTAL_CATALOG_REFRESH_COOLDOWN` 冷却期），则 `AccountService::query_role_data(&role_id, "wiki_catalog", &[])` 重新拉取全量 Wiki 目录、`save_total_catalog` 写盘并再次解析；⑤ 有新增则 `save_avatar_map` 回写文件，最后返回完整 map。
- ⚠️ **锁的作用域（2026-11 修复）**：本命令需要联网（`check_and_refresh_user_cred` + `query_role_data("wiki_catalog")`，后者要拉 3.7 MB 全量目录），而 `account_state` 是全局唯一的 `Arc<Mutex<AccountService>>`。**持锁只做「读配置 + 克隆服务」，随后立刻释放**：
  ```rust
  let (config_service, account) = {
      let guard = account_state.lock().await;
      (guard.get_config_service().clone(), guard.clone())
  };
  ```
  `AccountService` 因此标注了 `#[derive(Clone)]`（字段全是 `Arc` / `Option<AppHandle>`，克隆只复制指针、共享同一份缓存）。
  **历史 bug**：修复前整个函数都借用着 `account`，等于全程握着锁；切换角色时并发的 `get_saved_gacha_records` / `get_saved_weapon_gacha_records` 全排在锁后面，界面卡 2-5 秒才刷新数据。因为只有头像映射缺失/过期（真的要联网）时才慢，所以症状是「时有时无，像卡了一下」。
  **同类命令不必照搬**：`sync_*` / `get_arknights_gacha_categories` 本身就是要联网且用户可见进度条的长任务，独占锁是预期行为。

### `get_gacha_record_stats`
- 位置：gacha.rs:758（async）
- 参数：`account_state`、`gacha_state`、`arknights_gacha_state`、`role_id`
- 返回：`Result<serde_json::Value, String>`
- 逻辑：仅 `lookup_role_owner` 定位账号（不读令牌），**按游戏分流** `load_records_or_empty` 后在命令层组装统计 JSON：`user_id`、`server_id`、`last_sync_time`、`total_records`、`total_draws`、`total_gifts`、`by_pool`（`GachaService::group_records_by_pool` 取长度）、`by_rarity`（`count_by_rarity`）、`by_char`（`count_by_char`）。统计函数本身与游戏无关（`rarity` 已归一化为星数），因此两条链路共用。不发起网络请求。

---

## `src-tauri/src/commands/image.rs`
**职责**：图片与背景图的本地缓存/读写、终末地截图图库查询/删除（约 400 行 / 8 个命令 + 私有工具函数）。涉及目录：图片缓存目录（`paths::image_cache_dir`，按子目录分类）、背景目录（`paths::backgrounds_dir`，固定单文件 `bg.webp`）与当前 Windows 用户的 `Pictures/ENDFIELD`。

### `read_image_file`
- 位置：image.rs:177（同步）；参数：`path: String`；返回：`Result<tauri::ipc::Response, String>`（IPC **原始字节**，前端拿到 `ArrayBuffer`）；逻辑：`fs::read(&path)` 后原样返回，**不校验路径范围**（可读任意本地文件），错误信息含路径。
- 注意：不要改回 `Result<Vec<u8>, String>`。`Vec<u8>` 会被 Tauri 序列化成 JSON 数字数组，一张 583KB 的图标在 IPC 上膨胀到约 2.3MB 文本，前端 `JSON.parse` 再建一个约 4.6MB 的 `number[]`，合计约 12 倍于文件本身。调用方因此必须把返回值当 `ArrayBuffer` 用（长度取 `byteLength`，不是 `length`）。

### `get_image_cache_dir`
- 位置：image.rs:185（同步）；参数：无；返回：`Result<String, String>`；逻辑：`paths::image_cache_dir()` 并 `log_info!` 记录结果。

### `download_image`
- 位置：image.rs:198（async）
- 参数：`url: String`、`cache_dir: String`、`sub_dir: String`
- 返回：`Result<String, String>`（本地文件路径）
- 逻辑：① 空 URL 报错；② `file://` / `http://asset.localhost` 开头视为已本地化直接返回；③ `extract_filename_from_url` 去查询串取最后一段路径作文件名；④ `sub_dir` 为空时先 `resolve_url_subdir(&url)`（URL 注册表）定子目录，未命中则遍历 `all_sub_dir_names()` 扫描已有缓存命中即返回，仍无则回退 `misc`；⑤ `fs::create_dir_all` 建目录，文件已存在直接返回；⑥ 用 `reqwest` + `capture::send` GET（带 `Referer: https://game.skland.com/`）下载、写盘、返回路径。

### `download_feed_image` / `get_feed_download_dir` / `pick_feed_download_dir`
- 位置：image.rs（`download_feed_image` async；另两个同步）
- 参数：`download_feed_image(state: State<Arc<Mutex<ConfigService>>>, url: String)`；其余无参（`pick_feed_download_dir` 在桌面端用 rfd 原生目录选择框，移动端 stub 报错）
- 返回：`download_feed_image` → `Result<FeedImageDownload, String>`（`{ path, fileName, directory }`，camelCase）；`get_feed_download_dir` → `Result<String, String>`；`pick_feed_download_dir` → `Result<Option<String>, String>`
- 配置键：**`feed_image_download_dir`**（空串 / 未设置回落到默认 `图片/EndProtocol/Feed`，无图片目录时退回应用数据目录 `feed_downloads`）
- 逻辑：校验 http(s) URL → 读取配置目录并 `create_dir_all` → 从 URL 取文件名（清理非法字符，无扩展名补 `.webp`）→ 与 `download_image` 相同的 `reqwest` + `capture::send` GET（带 `Referer: https://game.skland.com/`）→ 校验 HTTP 状态与空响应 → 目标重名自动追加 ` (1)` 后缀（不覆盖已有文件）→ 写盘并返回最终路径。**不写图片缓存目录**。
- 调用方：`src/utils/imageDownloadService.ts` → `src/components/ui/image-download-button.tsx`（详情舞台 / 正文插图 / 评论图片 / 大图查看器顶栏）；设置页经 `get_feed_download_dir` / `pick_feed_download_dir` 展示与选择目录。

### `get_backgrounds_dir`
- 位置：image.rs:313（同步）；参数：无；返回：`Result<String, String>`；逻辑：`paths::backgrounds_dir()` + `log_info!`。

### `save_background_image`
- 位置：image.rs:324（同步）
- 参数：`data: String`（base64 或 `data:` URL）
- 返回：`Result<String, String>`（保存后路径）
- 逻辑：建背景目录 → **先删除目录内所有旧文件**（副作用：只保留一张背景）→ 剥掉 `data:…,` 前缀 → base64 解码 → 写入 `bg.webp` → 返回路径。

### `delete_background_image`
- 位置：image.rs:362（同步）；参数：无；返回：`Result<(), String>`；逻辑：遍历背景目录删除全部文件（任一删除失败即报错），`log_info!` 记录。

### `get_endfield_screenshots`
- 位置：image.rs:71（同步）；参数：无；返回：`Result<EndfieldScreenshotGallery, String>`。从 `%USERPROFILE%\Pictures\ENDFIELD` 列出常见图片文件（PNG/JPEG/BMP/WebP），返回目录路径、目录是否存在与文件名/路径/大小/修改时间；不跟随条目符号链接，按修改时间倒序。非 Windows 明确报错，尚不存在的目录作为空图库返回。

### `delete_endfield_screenshot`
- 位置：image.rs:138（同步）；参数：`file_name: String`；返回：`Result<(), String>`。只接受不含路径分隔符的支持图片文件名；通过符号链接元数据与规范化父目录校验后删除 `Pictures/ENDFIELD` 中的单个常规文件，不接受任意路径。

### 截图 OCR 命令（`commands/ocr.rs`）
- `initialize_ocr`：从配置的 HTTPS 源下载 PP-OCRv5 Mobile Recognition ONNX 模型和匹配字典，校验 SHA-256 后缓存至应用数据目录并创建可复用的 CPU Session。**只在用户显式开启图库 OCR 后由前端调用**，不随应用启动、也不随图库打开自动联网。
- `get_ocr_status` / `get_ocr_model_info`：读取初始化进度与模型元数据，不触发下载。
- `recognize_endfield_screenshot`：仅接收截图文件名，后端重新校验其位于 `Pictures/ENDFIELD`，通过 `spawn_blocking` 进行本地识别，返回 `{ uid, nickname, confidence, source }`；`source` 为 `footer`（左下角页脚命中）或 `full`（整图回退）。图片不经 IPC 传输，也不上传。
- `recognize_endfield_screenshots`：**批量版**，入参 `file_names: String[]`，返回逐张的 `{ fileName, uid, nickname, confidence, source, error }`。单张失败只体现在该条的 `error` 里，不影响其余图片。图库索引用这一个命令，而不是前端循环调用单张版——单张命令任一时刻只能占用一个 session，几十张图等于串行。
- 识别策略（`src-tauri/src/ocr/`）：**先只裁左下角页脚**（`preprocess.rs`：宽度取左半幅、高度按底部平板底色自适应检测，异常时回退固定 16% 高度），页脚取不到 UID 才回退整图。页脚路径通常 1–2 次推理即可命中，整图回退按墨迹量取前 8 行。
- 并行（`engine.rs`）：`Session::run` 要求 `&mut self`（ORT 内部状态非线程安全），所以用**会话池**而非共享加锁 session。池大小 = `min(可用并行度 / intra_op_threads, 8)`，各 session 通过 `PrepackedWeights` 共享算子权重；`recognize_batch` 在文件层面用 `std::thread::scope` 并行，取 session 用原子轮转让行级请求也能摊到不同 session。实测 21 张：串行 1817ms → 并行 635ms（2.86x）。
- 精度（不换模型）：唯一有效的旋钮是**对比度增强**（`PreprocessOptions::contrast`，默认 1.4，以中灰为轴拉伸）。注意 `scale`/`pad` 都是**负收益的几何空操作**：页脚昵称约 104×17px、宽高比 6.1，缩到 48 高后宽 293，仍小于模型 320 宽上限、并未被截断，先放大再缩回来只是多一次重采样。实测对比度 1.3–2.0 都能把 19/19 打满（关闭时 18/19）。
- `benchmark_preprocess_variants` / `benchmark_parallel_batch` / `benchmark_screenshot_directory` 是三个 `#[ignore]` 基准，靠 `ENDPROTOCOL_OCR_TEST_MODEL`、`_DICTIONARY`、`_DIR` 三个环境变量运行；换模型或游戏改版式后可据此重新标定。
- 当前配置的模型对象已发布在 R2（模型 16,557,276 字节 / 字典 74,012 字节，与代码内 SHA-256 一致）。

### 私有工具 `extract_filename_from_url`（image.rs:379-387）
去 `?` 查询串后取最后一个 `/` 之后的片段，空则 `None`。

---

## `src-tauri/src/commands/launcher.rs`
**职责**：游戏启动器（下载/校验/渠道切换/启动进程）的 IPC 层（约 1000 行 / 27 个命令）。命令以 `State<Arc<GameLauncherService>>` 直接取服务——服务**不再**被一把外层 `Mutex` 包住；会写安装目录的长任务（`launcher_install_or_update`、`launcher_verify_and_repair`、`launcher_install_preload`、`launcher_switch_channel`；`launcher_preload_download` 只写暂存不写安装目录、不做检测）先经 `acquire_write_gate` 取得 `write_gate`（容量 1 的 `Semaphore`）permit，再经 `check_and_lock_install_dir` 做**占用检测 + 操作锁**（`utils/dir_lock.rs`：Restart Manager 查谁锁了关键文件，被占用返回 `LOCKED_BY:进程名 (PID n)|…`；空闲则独占打开安装目录根下的 `.endprotocol.lock` 持有到任务结束——**不锁 exe/DLL**，否则任务自己的覆盖/删除会拿到 os error 32），然后执行，其余命令（公告/背景图/状态查询/扫描）不再被下载堵住。`launch_game` 启动前用 `dir_lock::is_locked` 探测操作锁，写任务期间拒绝启动游戏。涉及渠道的先经 `parse_channel` 把字符串转成 `GameChannel` 枚举；耗时操作通过回调 emit `launcher-progress` 事件推送进度，**该回调统一经 `progress_emitter` 节流**（见下节）。

### 进度事件节流（`throttled_progress` / `progress_emitter`）

Tauri 的 `emit` 每次调用就是一次 webview 的 `evaluate_script`：序列化整个 payload，投递到 **webview 的单一线程**上求值。而解包 / 部署 / 整包铺盘的热点循环是「每读 1 MiB 回调一次」，一次十几 GB 的差量更新会产生上百万次脚本求值，UI 线程全在跑脚本、渲染被挤干 —— 表现就是**后端一开始部署，前端界面整个卡住**。

实测依据：`%LOCALAPPDATA%\<app>\logs\app-*.log` 里同一分钟出现过 **283,418 条 `stage=applying`** 进度（≈4,700 条/秒，该日志累计 146 万条 applying 行、占全文 91%）。下载链路本有 500ms 的后台发射器兜底，但解包 / 部署 / 校验修复是**同步循环直接逐块回调**，绕过了那层节流。

| 符号 | 位置 | 说明 |
| --- | --- | --- |
| `PROGRESS_EMIT_INTERVAL` | L51 | 同一阶段内的最小发送间隔 **120ms** |
| `throttled_progress(emit)` | L71 | 包装发送闭包：同一阶段内的中间值按时间窗口合并；**阶段变化 / 终态（`completed`·`error`）/ 阶段完成（`total>0 && downloaded>=total`）永远立即放行**。锁中毒时宁可多发也不丢进度 |
| `progress_emitter(app)` | L105 | 构造某个命令专属、已节流的 `launcher-progress` 发送器；四个长任务命令（install_or_update / verify_and_repair / preload_download / install_preload）统一使用 |

效果：125 万次逐 MiB 回调 → **4 条事件**（阶段切换 + 完成终态）。前端百分比本就按帧渲染，肉眼无差别。

> 注意：`launcher_switch_channel` 走的是服务内的 `launcher://switch-progress` + `launcher://progress`（逐文件 emit，切换一次约 100~400 条），不在本节的 `launcher-progress` 通道上。

### 内部结构
- 1-9：导入（`models::game::*`、`GameLauncherService`、`Emitter`、`utils::official_launcher`）。
- 11-29：`launcher_get_process_read_bytes`（Win32 IO 计数器）。
- 41-48：`acquire_write_gate`；**50-113：进度节流 `PROGRESS_EMIT_INTERVAL` / `throttled_progress` / `progress_emitter`**。
- 31-50：`launcher_check_status`；52-102：`launcher_install_or_update`；104-159：`launcher_verify_and_repair`；161-170：`launcher_get_remote_version`；172-212：`launcher_preload_download`；214-248：`launcher_install_preload`；250-259：`launcher_get_payload_state`。
- 261-305：下载控制、切服取消与解密。
- 307-388：内容获取（banners / announcements / notice content / background media）。
- 389-522：`launcher_start_game`（原生快照清理残留 + 提权 helper 伪造官方父进程 + 回退直启）。
- 540-597：`launcher_get_disk_space`；599-668：扫描安装目录与渠道探测。
- 670-733：游戏运行检测与进程终止；735 起：`launcher_switch_channel`。

### `launcher_get_process_read_bytes`
- 位置：launcher.rs:47（同步）；参数：无；返回：`Result<u64, String>`；逻辑：Windows 下 `GetCurrentProcess` + `GetProcessIoCounters` 取 `ReadTransferCount`（任务管理器磁盘速率用），非 Windows 返回 `Ok(0)`。

### `launcher_check_status`
- 位置：launcher.rs:65（async）；参数：`service`、`channel: String`、`install_path: String`；返回：`Result<GameStatus, String>`；逻辑：`parse_channel` → 加锁 → `GameLauncherService::check_status(&ch, &install_path).await`。

### `launcher_install_or_update`
- 位置：launcher.rs:86（async）
- 参数：`app: AppHandle`、`service`、`channel`、`install_path`、`max_concurrent: Option<usize>`（缺省 8）、`resume: Option<bool>`（缺省 true）
- 返回：`Result<LauncherResult, String>`（业务失败也包成 `success:false` 的 `LauncherResult`，不返回 `Err`）
- 逻辑：构造**已节流**的 `progress_cb`（`progress_emitter`，同阶段 ≥120ms 一条，阶段变化/终态/阶段完成立即放行）emit `launcher-progress`；调 `GameLauncherService::install_or_update(&ch, &install_path, progress_cb, max_concurrent, resume)`，成功填 `version` 与 "Update to {v} completed"，失败填错误串。`resume` 决定取消/失败后是否保留分片与暂存。
- 事件：`launcher-progress`

### `launcher_verify_and_repair`
- 位置：launcher.rs:150（async）
- 参数：`app`、`service`、`channel`、`install_path`、`max_concurrent: Option<usize>`、`quick: Option<bool>`、`resume: Option<bool>`
- 返回：`Result<LauncherResult, String>`
- 逻辑：`GameLauncherService::verify_and_repair(..., max_concurrent.unwrap_or(12), quick.unwrap_or(false), resume.unwrap_or(true))`，进度同样 emit `launcher-progress`；结果包成 `LauncherResult`，发生错误时额外 emit `stage = "error"` 以结束前端进度状态。

### `launcher_get_remote_version`
- 位置：launcher.rs:210（async）；参数：`service`、`channel`；返回：`Result<RemotePackage, String>`；逻辑：`GameLauncherService::get_latest_package(&ch, None)` 取远程版本包（不带本地版本，因此不会返回 `pre_patch` 预下载信息）。

### `launcher_preload_download`
- 位置：launcher.rs:221（async）
- 参数：`app`、`service`、`channel`、`install_path`、`max_concurrent: Option<usize>`、`resume: Option<bool>`
- 返回：`Result<LauncherResult, String>`
- 逻辑：`GameLauncherService::preload_download(..., max_concurrent.unwrap_or(8), resume.unwrap_or(true), None)` 预下载官方预发布补丁分卷（服务内自行读本地版本以取 `pre_patch`），进度 emit `launcher-progress`。

### `launcher_install_preload`
- 位置：launcher.rs:266（async）
- 参数：`app`、`service`、`channel`、`install_path`、`max_concurrent: Option<usize>`、`resume: Option<bool>`
- 返回：`Result<LauncherResult, String>`
- 逻辑：调用 `GameLauncherService::install_preload`；复用已下载分卷或先下载并 MD5 校验，使用官方 `pkg.cd_key` 解压到暂存区并应用文件。命令完成后由前端再调用快速校验与修复；解压密码只保留在后端。
- 事件：`launcher-progress`

### `launcher_get_payload_state`
- 位置：launcher.rs:310（async）；参数：`service`、`channel`；返回：`Result<Option<PayloadState>, String>`；逻辑：`GameLauncherService::get_payload_state(&ch)`，返回上次安装/更新的 payload 状态。

### `launcher_cancel_download`
- 位置：launcher.rs:321（async）；参数：`install_path: Option<String>`；返回：`Result<(), String>`；逻辑：给了非空路径时先调 `game_launcher_service::request_cancel_cleanup()` 记录删除意图，再置取消标志并 `cleanup_staging_files(&path)`；不给路径时仅 `cancel_download()`，后台任务会保留分片与暂存以便续传。**不加 service 锁**。

### `launcher_has_download_cache`
- 位置：launcher.rs:340（async）；参数：`install_path: String`；返回：`Result<bool, String>`；逻辑：`game_launcher_service::has_download_cache(&path)` 判断是否有暂存目录或 `.download` 文件。

### `launcher_read_official_update_state`
- 位置：launcher.rs（async）；参数：`channel: GameChannel`、`install_path: String`；返回：`Result<Option<OfficialUpdateState>, String>`；逻辑：先 `resolve_game_uuid(&channel, Some(&path))` 解析 GameUUID，再读 `launcher_tmp\<GameUUID>\update_state.data`。
- 该文件是**官方明文 JSON**（`uuid`/`dest_version`/`step`/`state`，`step`、`state` 被夹逼到 0..2）；本软件**只读不写**——官方在文件缺失时视为干净状态，写入若语义偏差会让官方误判“更新中断”。
- 返回 `None`（文件不存在 / 非法 JSON / 读失败）时，调用方应按干净状态处理。

### `launcher_reset_download_cancel`
- 位置：launcher.rs:348（async）；参数：无；返回：`Result<(), String>`；逻辑：`game_launcher_service::reset_download_cancel()`。

### `launcher_cancel_switch`
- 位置：launcher.rs:354（async）；参数：无；返回：`Result<(), String>`；逻辑：`game_launcher_service::cancel_switch()` 取消渠道切换。

### `launcher_cancel_all`
- 位置：launcher.rs:360（async）；参数：无；返回：`Result<(), String>`；逻辑：依次 `cancel_download()` + `cancel_switch()`。

### `launcher_decrypt_file`
- 位置：launcher.rs:367（async）；参数：`file_path: String`；返回：`Result<String, String>`；逻辑：`utils::hg_crypto::decrypt_file_to_string(&file_path)` 解密游戏资源文件并返回文本。

### `launcher_get_banners`
- 位置：launcher.rs:373（async）；参数：`service`、`channel`；返回：`Result<Vec<BannerItem>, String>`；逻辑：`GameLauncherService::get_banners(&ch)`（本渠道没有 Banner 时用回落渠道的补上）。

### `launcher_get_announcements`
- 位置：launcher.rs:384（async）；参数：`service`、`channel`；返回：`Result<Vec<AnnouncementItem>, String>`；逻辑：`GameLauncherService::get_announcements(&ch)`（本渠道没有公告时用回落渠道的补上）。

### `launcher_get_notice_content`
- 位置：launcher.rs:395（async）；参数：`service`、`channel`；返回：`Result<LauncherNoticeContent, String>`；逻辑：`GameLauncherService::get_notice_content(&ch)`（Banner + 公告 + 右侧栏 `sidebars` 合并内容，一次 `batch_proxy_web_raw` 带 `get_banner`/`get_announcement`/`get_sidebar` 三项）。三项内容**各自独立**在为空时用回落渠道补（B服 → 官服、GooglePlay → Global），详见 [services_launcher.md](services_launcher.md) 的「公告内容回落」。

### `launcher_get_background_image`
- 位置：launcher.rs:406（async）；参数：`service`、`channel`；返回：`Result<Option<BackgroundMedia>, String>`；逻辑：`GameLauncherService::get_background_image(&ch)`。

### `launcher_start_game`
- 位置：launcher.rs:461（async）
- 参数：`config_service: State<Arc<StdMutex<ConfigService>>>`、`install_path: String`、`channel: String`、`dx11: Option<bool>`（为 `None` 时读取配置 `launcher_dx11`，缺省 false）
- 返回：`Result<LauncherResult, String>`
- 逻辑：用 `ch.executable_name()` 拼 exe 路径，不存在直接返回 `success:false`；启用 DX11 时构造游戏参数 `vec!["-force-d3d11"]`；先 `process::terminate_processes(exe_name)` 清理残留（原生快照 + `TerminateProcess`，无残留时立刻返回，旧实现的 `taskkill /F /IM` + `sleep(500ms)` 已移除）。
  - **明日方舟直接启动**：`Arknights.exe` / `ArknightsBase.dll` / `GameAssembly.dll` 里都不存在 `Games.exe` / `WinVerifyTrust` 相关字符串（实测），方舟不校验父进程，所以 `ch.is_arknights()` 时清完残留直接 `direct_launch`，不走提权 helper 那条路。
  - **终末地**：（Windows）在 `spawn_blocking` 中调用 `official_launcher::launch_via_official_parent` —— **游戏会校验自己的直接父进程必须是签名有效的官方 `Games.exe`**，该函数先查找 + 验签官方启动器（失败即 `no_launcher`），然后分两条路径：应用**已提权**时由当前进程直接创建「挂起且永不运行的官方启动器 + 以其为父进程的游戏进程」（保留 Steam overlay 的 `CreateProcess` 注入链），创建完成后立即拉起独立的**会话驻守进程**（`--endfield-session-keeper`，继承游戏 / 挂起父进程 / 清理 Job 句柄）接管收尾 —— 应用退出（关窗 / 崩溃 / 更新重启）不再连带结束游戏，游戏退出后由驻守进程清理挂起启动器；**未提权**时用 `ShellExecuteExW("runas")` 以 `--endfield-launch-helper` 提权重启自身完成创建，命令侧用 2.5s 宽限期 + 状态文件判断 helper 是启动阶段失败还是游戏已创建（helper 本身驻守到游戏退出，同样与应用生命周期解耦）。找不到签名有效的官方启动器时回退 `direct_launch`（`ShellExecuteW(SW_SHOWNORMAL)` + 游戏参数，即旧行为）并把原因放进 `LauncherResult.warning`。若当前进程由 Steam 拉起（`SteamClientLaunch` / `SteamAppId` / `SteamGameId` / `SteamOverlayGameId` 之一存在）且未提权，额外在 `warning` 返回 `overlay_unavailable`。非 Windows 走 `Command::spawn` 并传入 `game_arguments`。实际实现在 `launch_game`（launcher.rs:477），供静默启动直接调用。启动前先以应用权限调用 `process::terminate_processes`；应用未提权时它无法结束上一局由提权进程创建的残留（结果为 `AccessDenied`，仅记 debug），提权 helper 在创建新游戏前会再调用一次同一原语清理。
- 并发保护：`static LAUNCH_IN_FLIGHT`（launcher.rs:405）保证同一时刻只有一次启动，避免重复点击弹出两次 UAC / 留下两套挂起的父进程。

#### `launcher_start_game` 的 `message` / `warning` token 契约

`message`（失败时）与 `warning`（回退提示）都是 `"<token>: <detail>"` 形式：`token` 由前端映射到 i18n 文案（`src/utils/launcherService.ts` 的 `LAUNCH_TOKEN_KEYS`），`detail` 是后端给的技术细节（英文诊断、Win32 码）。

| token | 含义 | 触发点 |
| --- | --- | --- |
| `not_found` | 游戏可执行文件不存在 | 命令内 exe 存在性检查 |
| `no_launcher` | 未找到签名有效的官方启动器 | `official_launcher::find_official_launcher` |
| `cancelled` | 用户在 UAC 上点了「否」 | `ShellExecuteExW` → `ERROR_CANCELLED(1223)` |
| `create` | 创建启动器父进程 / 游戏进程失败 | helper 退出码 2 / 4 |
| `wait_failed` | 等待游戏退出失败 | helper 退出码 8 |
| `fallback` | 已回退到直接启动（`warning` 字段专用，不是失败） | `no_launcher` 回退成功后 |
| `overlay_unavailable` | Steam 未提权，Overlay 无法注入到管理员游戏（`warning` 字段专用，不是失败） | Steam 启动上下文 + 当前进程未提权 |
| `unknown` | 其它（含 helper 提前退出的未知码、启动中重复点击） | 兜底 |

### `launcher_browse_folder`
- 位置：launcher.rs:658（同步）；参数：无；返回：`Result<Option<String>, String>`；逻辑：`rfd::FileDialog::new().set_title("Select Game Directory").pick_folder()`，取消返回 `None`。

### `launcher_get_disk_space`
- 位置：launcher.rs:675（async）
- 参数：`path: String`
- 返回：`Result<DiskSpace, String>`（`{total, free}` 字节）
- 逻辑：沿 `ancestors()` 找第一个存在的根路径，Windows 下起 `powershell -NoProfile -Command "Get-PSDrive …"` 解析 `Used|Free` 并相加得 total；非 Windows 返回 `u64::MAX` 占位。

### `launcher_scan_install_dir`
- 位置：launcher.rs:734（async）；参数：`service`、`channel`、`install_path`；返回：`Result<FileScanResult, String>`；逻辑：`GameLauncherService::scan_install_dir(&ch, &install_path)` 扫描已有文件完整性。

### `launcher_detect_channel`
- 位置：launcher.rs:770（async）；参数：`install_path: String`；返回：`Result<Option<String>, String>`
- 逻辑：先按游戏分派（`Endfield.exe`+`Endfield_Data` / `Arknights.exe`+`Arknights_Data`，两者都要有 `config.ini`，否则 `None`）：
  - **明日方舟**（`Arknights.exe`+`Arknights_Data`）：用 `read_config_profile`（launcher.rs:730）解密 `config.ini` 读 `appcode`/`channel`，`channel=2` → `arknights_bilibili`，其余 → `arknights`。官方两个渠道共用同一 appcode `GzD1CpaWgmSq1wew`，只有 `channel` 能区分。
  - **终末地**：先按特征 DLL 判定 `glextra.dll`+`play_pc_sdk.dll`+`manifest.xml` → `google_play`，`gfsdk.dll`+`glfoundation.dll` → `global`，`PCGameSDK.dll` → `bilibili`，`hgsdk.dll` → `official`；都认不出时回退到 `config.ini` 的 `channel`（appcode 必须等于 `6LL0KJuqHBVz33WK`）。
- 纯本地，不联网。`config.ini` 是固定 AES-256-CBC 加密的渠道档案（与 `game_files` 同一套密钥），比特征 DLL 更权威。

### `launcher_check_executable`
- 位置：launcher.rs:845（同步）；参数：`install_path: String`、`channel: String`；返回：`Result<bool, String>`；逻辑：`parse_channel` → `Path::exists` 判断渠道对应 exe 是否存在。

### `launcher_check_game_running`
- 位置：launcher.rs:853（异步）；参数：`channel: String`；返回：`Result<bool, String>`；逻辑：`parse_channel` → `utils::process::is_process_running(ch.process_name())`（进程快照取得同名 PID，任一 PID 拥有顶层窗口或在 90 秒启动宽限内才视为运行中；无窗口的崩溃/挂起残留返回 false）。前端游戏面板每 3 秒调用；快照与窗口判定在 `spawn_blocking` 中执行，不阻塞 Tauri 主线程。

### `launcher_get_game_playtime`
- 位置：launcher.rs:1082（同步）；参数：`game: Option<String>`（`endfield` / `arknights`，缺省或非法一律按终末地处理）；返回：`GamePlaytime`（`{ game, total_seconds, session_seconds, running }`）；逻辑：`game` 经 `utils::game_playtime::PlaytimeGame::parse` 解析后调 `utils::game_playtime::snapshot(game)`，返回**该游戏**的累计总时长（不含当前会话）+ 当前会话时长 + 运行态。由后台探测任务 `utils::game_playtime` 维护，仅在 EndProtocol 运行期间统计；**两个游戏各计各的**（各自会话、各自总时长键），所以必须传游戏名。

### `launcher_kill_game`
- 位置：launcher.rs:873（async）
- 参数：`channel: String`
- 返回：`Result<bool, String>`（`true` = 进程已结束；`false` = 本来就没有同名进程；失败时 `Err("<token>: <detail>")`，token 为 `cancelled` / `kill_failed` / `unknown`）
- 逻辑：`parse_channel` → `spawn_blocking` 里先 `process::exists_once`（单次快照预检，无残留直接返回 `false`），再走 `official_launcher::kill_game_process`：① 就地 `process::terminate_processes`（原生快照 + `OpenProcess(PROCESS_TERMINATE)`/`TerminateProcess`，含后代进程树；`Terminated`/`Nothing` 到此为止，不弹 UAC）；② 结果为 `AccessDenied` 或 `StillRunning` 时用 `ShellExecuteExW("runas")` 以 `--endfield-kill-helper --name <Endfield.exe>` 重启自身（`crate::run` 在 logger/Tauri 初始化前由 `try_run_kill_helper` 截获），并阻塞等待 helper 退出码（上限 10 秒）。游戏由提权 helper 创建，未提权的 `TerminateProcess` 只会拿到 `ERROR_ACCESS_DENIED` —— 这正是旧实现「点了停止没反应」的原因；`AccessDenied` 由 `TerminateOutcome` 直接给出，因此不需要再等一轮存活轮询（旧实现的两轮 `has_processes` + `taskkill` 子进程合计约 10 秒，是「UAC 弹得慢」的主因）。旧实现的 `wmic` 兜底已移除（`wmic` 在新版 Windows 已弃用，且同样过不了权限边界）。

### `launcher_switch_channel`
- 位置：launcher.rs:912（async）
- 参数：`service`、`from_channel: String`、`to_channel: String`、`install_path: String`、`app: AppHandle`
- 返回：`Result<String, String>`（成功消息）
- 逻辑：两个 channel 都经 `parse_channel` 校验，然后 `GameLauncherService::switch_channel(&from, &to, &install_path, app).await`（service 内部可用 app emit 进度/事件）。

---

## `src-tauri/src/commands/diagnostics.rs`
**职责**：崩溃处理与诊断导出 IPC（48 行 / 6 个命令）。转发到 `utils::crash`、`utils::api_health`、`utils::diagnostics`。

### `get_log_dir`
- 位置：diagnostics.rs:7（同步）
- 参数：无
- 返回：`Result<String, String>`
- 逻辑：`utils::paths::log_dir()` 返回应用日志目录；前端配合 `revealItemInDir` 打开。

### `export_diagnostics`
- 位置：diagnostics.rs:15（同步）
- 参数：`app: AppHandle`、`frontend_logs: Vec<FrontendLogEntry>`、`context: Option<String>`（前端 `invoke` 传 `frontendLogs` / `context`）
- 返回：`Result<String, String>`（zip 文件绝对路径）
- 逻辑：`utils::diagnostics::export` 打包前端日志、后端内存日志、日志文件、崩溃报告与 manifest。

### `get_pending_crash_reports`
- 位置：diagnostics.rs:25（同步）
- 参数：无
- 返回：`Vec<CrashReportInfo>`
- 逻辑：`utils::crash::pending_reports`；启动时前端若拿到非空列表则弹出「上次运行异常退出」提示。

### `ack_crash_reports`
- 位置：diagnostics.rs:31（同步）
- 参数：`paths: Vec<String>`
- 返回：`Result<(), String>`
- 逻辑：`utils::crash::acknowledge` 在崩溃报告旁写 `.log.ack`，避免下次启动重复提示。

### `get_api_health`
- 位置：diagnostics.rs:37（同步）
- 参数：无
- 返回：`ApiHealthSnapshot`
- 逻辑：`utils::api_health::snapshot`；前端在启动阶段轮询作为事件漏收兜底。

### `reset_api_health`
- 位置：diagnostics.rs:43（同步）
- 参数：无
- 返回：`()`
- 逻辑：`utils::api_health::reset`；用户点击「已修复，重试」后解除熔断，随后前端重载页面。

---

## `src-tauri/src/commands/logs.rs`
**职责**：后端日志读取与级别调整（2 个命令）。

### `get_backend_logs`
- 位置：logs.rs:4，`#[tauri::command]`（**同步**）
- 参数：无
- 返回：`Vec<LogEntry>`
- 逻辑：`utils::logger::get_logger().get_recent_logs()` 返回当前会话的全部内存日志；注意返回类型不是 `Result`。

### `set_log_level`
- 位置：logs.rs:11，`#[tauri::command]`（**同步**）
- 参数：`level: String`
- 返回：`Result<(), String>`
- 逻辑：`LogLevel::parse(&level)`（大小写不敏感，支持 `warning`）→ `utils::logger::set_log_level(parsed)` 更新全局原子级别；未知级别返回 `"Unknown log level: ..."`。持久化由前端 `setLogLevel` 写入 `log_level` 配置，后端启动时在 `lib.rs` setup 中读取。

---

## `src-tauri/src/commands/tray.rs`
**职责**：托盘菜单/托盘面板的 IPC（98 行 / 8 个命令）。配置键固定为 `tray_user_info`（类型 `TrayUserInfo`），菜单刷新调用 `crate::tray` 模块的函数。

### `get_tray_user_info`
- 位置：tray.rs:8（同步）
- 参数：`config_service: State<'_, Arc<std::sync::Mutex<ConfigService>>>`
- 返回：`Result<TrayUserInfo, String>`
- 逻辑：`ConfigService::get::<TrayUserInfo>("tray_user_info")`，缺失时返回 `TrayUserInfo::default()`。

### `set_tray_user`
- 位置：tray.rs:19（同步）
- 参数：`app: AppHandle<R>`、`config_service`、`role_id: String`
- 返回：`Result<(), String>`
- 逻辑：读出已有 `tray_user_info`（或默认），只改 `role_id` 字段 → `ConfigService::set("tray_user_info", …)` 持久化 → `crate::tray::update_tray_menu(&app, &user_info)` 刷新托盘菜单。
- 配置键：`tray_user_info`

### `update_tray_user_data`
- 位置：tray.rs:45（同步）
- 参数：`app`、`config_service`、`user_info: TrayUserInfo`
- 返回：`Result<(), String>`
- 逻辑：前端拉到最新数据后整体覆盖写 `tray_user_info`，再 `update_tray_menu` 刷新菜单。`user_info` 由 `src/utils/trayService.ts` 的 `refreshTrayUserData()` 组装（含 `accountLevel` 游戏账号等级与 `bpCurLevel`/`bpMaxLevel` 通行证等级）。

### `show_tray_panel`
- 位置：tray.rs:66（同步）；参数：`app: AppHandle<R>`；返回：`Result<(), String>`；逻辑：`crate::tray::show_tray_panel(&app)` 显示托盘浮层窗口。

### `hide_tray_panel`
- 位置：tray.rs:72（同步）；参数：`app`；返回：`Result<(), String>`；逻辑：`crate::tray::hide_tray_panel(&app)`。

### `show_main_window`
- 位置：tray.rs:78（同步）；参数：`app`；返回：`Result<(), String>`；逻辑：`crate::tray::show_main_window_focus(&app)` 显示并聚焦主窗口，随后 `hide_tray_panel(&app)` 收起浮层。

### `app_quit`
- 位置：tray.rs:87（同步）；参数：`app`；返回：`()`；逻辑：`app.exit(0)` 直接退出进程。

### `tray_available`
- 位置：tray.rs:96（同步）；参数：无；返回：`bool`
- 逻辑：`crate::tray::is_tray_available()`。Windows/macOS 托盘恒可用；Linux 上需要托盘构建成功且会话总线里存在 `org.kde.StatusNotifierWatcher`（GNOME 默认没有，`TrayIconBuilder::build()` 却会成功），否则返回 false。前端据此隐藏「最小化到托盘」。

---

## `src-tauri/src/commands/updater.rs`
**职责**：应用自更新所需的通用原语（下载/写文件/装包，含 10 个命令）。Tauri updater 插件按本机平台检查、验签、安装；Android 单独检查 GitHub Release APK 并由系统安装器确认。另含模块级静态 `DOWNLOAD_CANCELLED: AtomicBool` 作为下载取消开关。

### `write_file`
- 位置：updater.rs:150（同步）；参数：`path: String`、`data: Vec<u8>`；返回：`Result<(), String>`；逻辑：`fs::create_dir_all(parent)` 后 `fs::write`，**任意路径皆可写**。

### `get_temp_dir`
- 位置：updater.rs:161（同步）；参数：无；返回：`Result<String, String>`；逻辑：`std::env::temp_dir()` 字符串化。

### `fetch_url`
- 位置：updater.rs:203（async）；参数：`url: String`；返回：`Result<String, String>`；逻辑：`capture::send(&client, client.get(&url))` 后 `resp.text()`，**任意 URL 可 GET**。

### `cancel_download`
- 位置：updater.rs:181（同步）；参数：无；返回：`()`；逻辑：`DOWNLOAD_CANCELLED.store(true, SeqCst)`，`install_update_endpoint` 下载循环下次检查时退出并删除半成品文件。

### `reset_download_cancel`
- 位置：updater.rs:187（同步）；参数：无；返回：`()`；逻辑：`DOWNLOAD_CANCELLED.store(false, SeqCst)`，`install_update_endpoint` 启动前复位。

### `download_file`
- 位置：updater.rs:195（async）
- 参数：`app: AppHandle`、`url: String`、`path: String`
- 返回：`Result<u64, String>`（写入的总字节数）
- 逻辑：开始时重置取消标志 → `capture::send_stream` 取流 → 建父目录与目标文件 → 逐 chunk 写盘，每累计 ≥256KB（或下完）`app.emit("download-progress", {downloaded, total})`；检测到取消标志则删除文件并返回 `Err("Download cancelled")`；结束 `flush` 并返回字节数。
- 事件：`download-progress`

### `download_android_apk`
- 位置：updater.rs:348（Android async；其他目标为 stub）
- 参数：`app: AppHandle`、`url: String`
- 返回：`Result<String, String>`（已下载 APK 的私有缓存路径）
- 逻辑：URL 白名单由 `is_allowed_apk_url` 判定——`gitHub.com` 只接受 `/mon3tr-dev/endprotocol/releases/download/` 前缀，镜像 `updates.msk-network.cn` 只接受 `/stable/` 或 `/preview/` 前缀，两者都必须以 `.apk` 结尾且为 https；随后流式下载到 app cache 的 `updates` 目录，支持 `cancel_download`，下载失败删除 `.part` 文件。
- 事件：`download-progress`

### `get_android_abi`
- 位置：updater.rs:300（同步；非 Android 返回 `None`）
- 参数：无
- 返回：`Option<String>`——Android ABI 名（`arm64-v8a` / `armeabi-v7a` / `x86` / `x86_64`）
- 逻辑：把 `std::env::consts::ARCH` 映射到 Android 的 ABI 命名。启动的二进制就是所安装 APK 的 ABI，因此不需要 JNI 或 `android.os.Build` 反射。前端 `resolveAndroidAbi` 用它从 Release 的拆分 APK 里挑本机那一份（`latest.json` 的 `android.apks[abi]`）。

### `check_update_endpoint`
- 位置：updater.rs:58（async）
- 参数：`app: AppHandle`、`endpoint: String`
- 返回：`Result<Option<UpdateEndpointInfo>, String>`
- 逻辑：仅允许稳定/预览镜像、GitHub latest 或指定版本 Release 清单；通过 updater builder 检查本机目标与更新版本。`date` 字段将插件的 `OffsetDateTime` 格式化为 RFC 3339（`time` crate，Cargo.toml 显式依赖 `time 0.3 + formatting`）——直接 `to_string()` 产出的是 `"2026-11-01 10:09:39.585 +00:00:00"` 空格分隔格式，JS `new Date()` 解析为 Invalid Date。

### `install_update_endpoint`
- 位置：updater.rs（async）
- 参数：`app: AppHandle`、`endpoint: String`
- 返回：`Result<(), String>`
- 逻辑：启动前复位取消标志；仅允许受限端点；**默认按 8 片并行下载**更新包（`UPDATE_SLICE_COUNT = 8`，常量写死、不读配置、不暴露给设置页），复用 [`utils/slice_download.rs`](utils.md#src-tauriutilslice_downloadrs) 的 `download_sliced_with`，取消判定走本模块的 `update_download_cancelled`（各模块取消标志本是各自的 `static`，引擎因此用函数指针参数化）。
- 进度：分片任务只把真实新增字节累加进共享 `Arc<AtomicU64>`；另一个 `tokio::spawn` 的轮询任务每 250ms 统一 emit 一次 `download-progress`（`{downloaded,total}`），避免 8 个分片各自高频 emit 造成事件风暴。分片结束 `abort()` 该任务并补发一次终值。
- 退路：`Ok(None)`（服务端不支持 `Range`／包太小）或分片失败时，清掉 `*<PART_SUFFIX><n>` 残留后走 `sequential_download_update`（原单连接流式下载），两条路径共用同一组进度计数器，前端不区分。
- 完成：读字节并用 `update.install(bytes)` 验签安装；取消时删除半成品并返回错误。

> **为什么固定 8 片**：更新包单连接常跑不满带宽。分片数做常量而非配置项，避免每台机器各自调参；引擎自身的 `min_slice_bytes` 已下调到 1 MiB（默认 4 MiB 会让几十 MB 的包只切出 5~6 片，凑不满 8）。

### `run_installer`
- 位置：updater.rs:260（windows）/280（not-windows）（async）
- 参数：`app: AppHandle`、`path: String`
- 返回：`Result<(), String>`
- 逻辑：Windows 下以 `CREATE_NO_WINDOW` 标志静默启动安装器并传 `/S`（NSIS 静默参数），`sleep(2s)` 等安装器起来后 `app.exit(0)` 让出文件占用，由安装器替换并重启应用；非 Windows 返回明确的不支持错误。

---

## `src-tauri/src/commands/window.rs`
**职责**：主窗口控制（4 个命令）+ 仪表盘标签页快照（2 个命令）+ 私有辅助函数。窗口命令全部针对标签为 `"main"` 的窗口，均为同步命令；快照命令 Windows 专用（GDI PrintWindow），非 Windows 返回不支持。

> ⚠️ **取窗必须用 `Manager::get_window`，不能用 `get_webview_window`**：`get_webview_window` 内部先 `get_webview(label)` 再检查 `window.is_webview_window()`，后者要求该窗口下**所有** webview 的 label 都等于窗口 label（tauri-2.12 `src/window/mod.rs:1257`）。in-app browser 打开时主窗口 "main" 下多出 label 为 `inapp-browser-N` 的子 webview，于是 `get_webview_window("main")` 返回 `None`，所有窗口命令会**静默失效**（表现为按钮点了没反应）。`Manager::get_window` 按窗口 label 查，不受子 webview 影响。

### `minimize_window`
- 位置：window.rs:33（同步）；参数：`app: tauri::AppHandle<R>`；返回：`()`；逻辑：`main_window(&app)` → `window.minimize()`（忽略错误）。

### `toggle_maximize_window`
- 位置：window.rs:40（同步）；参数：`app`；返回：`()`；逻辑：`main_window(&app)` → `is_maximized()`（失败按 false）→ 已最大化则 `unmaximize()`，否则 `maximize()`。

### `close_window`
- 位置：window.rs:51（同步）；参数：`app`；返回：`()`；逻辑：`main_window(&app)` → `window.close()`，忽略错误。

### `minimize_to_tray`
- 位置：window.rs:58（同步）；参数：`app`；返回：`Result<(), String>`；逻辑：`main_window(&app)` → `window.hide()` 隐藏主窗口到托盘，错误转字符串。

### `save_tab_snapshot`
- 位置：window.rs:80（`#[cfg(windows)]` 异步）/ 102（非 Windows 桩，返回错误）；参数：`app`、`tab_id: String`、`x/y/width/height: u32`（客户区物理像素矩形）；返回：`Result<String, String>`（PNG 路径）。
- 逻辑：`main_window` → `window.hwnd()` → HWND 转 `isize` 跨线程 → `spawn_blocking` 内 `save_tab_snapshot_sync`：`GetClientRect` 取客户区尺寸并把请求矩形夹进边界 → `GetDC`/`CreateCompatibleDC`/`CreateCompatibleBitmap` → `PrintWindow(PW_CLIENTONLY | PW_RENDERFULLCONTENT)`（常量 2 由本地定义，windows-sys 0.61 未导出；WebView2 内容必须带该标志否则截成空白）→ `GetDIBits`（负高度=自顶而下）读回 BGRA → 裁切 + BGRA→RGBA → `png` crate 编码写盘。
- 存储：`<app_data>/snapshots/<tab_id>-<时间戳>.png`；写新前 `prune_snapshots` 删除同 tab 旧文件（只留最新）。文件名带时间戳：`imageCacheManager` 与浏览器均按路径缓存图片，新文件名保证重拍后的快照不被陈旧 blob 顶替。
- 校验：`validate_tab_id`（≤64 字符、仅字母数字 `-` `_`）；尺寸 0 或 >8192 拒绝。

### `delete_tab_snapshot`
- 位置：window.rs:115（同步）；参数：`tab_id`；返回：`Result<(), String>`；逻辑：校验 id 后 `prune_snapshots` 删除该标签页全部快照。前端经 `tabSnapshotService.deleteTabSnapshotFile` 调用（删除标签页时）。

### `main_window`（私有辅助）
- 位置：window.rs:28；参数：`&tauri::AppHandle<R>`；返回：`Option<tauri::Window<R>>`；逻辑：`app.get_window("main")`。取不到时返回 `None`，调用方全部静默跳过。

### 私有辅助（快照相关）
- `snapshots_dir` / `snapshot_file_name` / `prune_snapshots` / `validate_tab_id`：路径与命名策略；`save_tab_snapshot_sync`：GDI 截图 + 裁切 + PNG 落盘主体（仅 Windows 编译）。

---

## `src-tauri/src/commands/system_resource.rs`
**职责**：系统资源采集命令入口（1 个命令）。仅做状态取用与线程调度，实际采集逻辑在 `services/system_resource_service.rs`。

### `get_system_snapshot`
- 位置：system_resource.rs:9（异步）；参数：`state: State<Arc<Mutex<SystemResourceService>>>`；返回：`Result<SystemSnapshot, String>`。
- 逻辑：克隆 `Arc` → `tauri::async_runtime::spawn_blocking` 内加锁并调用 `SystemResourceService::snapshot()`，避免高频轮询阻塞异步运行时；锁/线程错误转 `String`。
- 采集内容：CPU（总体/单核使用率、**实测频率**（PDH `% Processor Performance` × 标称频率，可用 `frequency_is_actual` 判断）、温度）、内存/Swap、GPU（nvidia-smi，尽力而为）、磁盘列表（容量/读写速率）、网卡列表（上下行速率/累计），以及 host/os/uptime；部分失败以 `errors: Vec<String>`（如 `gpu_unavailable`、`no_disk`）返回。

---

## `src-tauri/src/commands/proxy.rs`
**职责**：设置页「网络」分区的代理专用命令（6 个：4 同步 + 2 async），负责代理配置的读写与生效、系统代理读取、连通性测试、自动嗅探常用代理端口。真正的配置解析与代理构造在 `utils/proxy.rs`。

### `get_proxy_settings`
- 位置：proxy.rs:56（同步）；参数：`state: State<Arc<Mutex<ConfigService>>>`；返回：`Value`。
- 逻辑：`ConfigService::get_proxy_config()`，为 `None` 时返回空配置对象（`empty_proxy_config()`，`enabled:false, type:"http", host:"", port:8080`）。

### `save_proxy_settings`
- 位置：proxy.rs:66（同步）；参数：`state`、`config: Value`；返回：`Result<Value, String>`。
- 逻辑：`ConfigService::set_proxy_config(config.clone())` → `utils::http_client::set_global_proxy_config(Some(config.clone()))` → 回传配置。写盘与全局缓存同时更新，因此**保存后无需重启即可对所有已配置代理的 HTTP 请求生效**。

### `clear_proxy_settings`
- 位置：proxy.rs:80（同步）；参数：`state`；返回：`bool`。
- 逻辑：`ConfigService::remove_proxy_config()` + 全局代理缓存置 `None`；锁失败时返回 `false` 但缓存依旧清空。

### `read_system_proxy`
- 位置：proxy.rs:14（同步）；参数：无；返回：`SystemProxyInfo`（`enabled`/`proxy_type`/`host`/`port`/`username`/`password`/`pac_url`/`from_env`）。
- 逻辑：`utils::proxy::read_system_proxy()`：Windows 优先读注册表 `HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings` 的 `ProxyEnable`/`ProxyServer`/`AutoConfigURL`；未启用或无 `ProxyServer` 时回退环境变量 `HTTPS_PROXY`/`HTTP_PROXY`/`ALL_PROXY`（大小写都认，`from_env=true`）。PAC 脚本无法解析，只通过 `pac_url` 回传供界面提示。

### `test_proxy_connection`
- 位置：proxy.rs:30（async）；参数：`state`、`config: Option<Value>`、`url: Option<String>`；返回：`Result<TestConnectionResult, String>`（`{status, duration_ms}`）。
- 逻辑：`config` 为空时回退已保存的 `proxy_config`；`utils::proxy::test_connection(&config, &url, 15)`，默认探测 `https://www.gstatic.com/generate_204`，能收到任何 HTTP 响应即视为代理可用。

### `auto_detect_proxy`
- 位置：proxy.rs:58（async）；参数：无；返回：`Result<ProxyConfigValue, String>`（`{enabled, proxy_type, host, port, username, password, remote_dns, exclude}`）。
- 逻辑：`utils::proxy::auto_detect_proxy()`：按顺序探测本地常用代理端口（HTTP 7890/8080/10809/8888/8118/1080，SOCKS5 10808/7891/1080/1081/7890/8080），每个端口对 gstatic 204 与百度两个 URL 用 3 秒超时发起连通性测试（任一 URL 有成功响应即认为该代理可用），首个成功的即返回配置；全部失败则返回错误。

---

## src-tauri/src/commands/feed.rs

森空岛首页媒体推送（推荐流）的命令层：**只读**（推荐流 / 视频连播流 / 详情 /
评论 / 游戏列表 / 作者主页 / 作者作品 / 搜索）+ **写**（点赞 / 收藏 / 关注 /
评论）。端点与字段来源见 [`docs/feed_api.md`](../../../docs/feed_api.md)
（由 Android 客户端抓包反推；第二批抓包 `F:\catch1` 见该文 §11）。

> **写操作是「显式定向」而不是 toggle**：`F:\catch1` 抓包（seq 180/182/183/185）
> 证明点赞与收藏**各有独立的正向与取消端点**，所以这几个命令都收一个 `on: bool`，
> 由后端选端点。旧的 toggle 语义在「请求失败后重试」时会翻错方向。

> 所有命令都通过 `feed_credentials!` 宏取凭据：锁**只包住取凭据**，网络请求前
> 已放开 —— 持锁跨 await 会把整个账户服务卡死。

### `get_skland_feed`
- 位置：feed.rs:58（async）
- 参数：`state: State<'_, Arc<Mutex<AccountService>>>`、`user_id: String`、`game_id: Option<i32>`（默认 `0` = 全部游戏）、`cate_id: Option<i32>`（默认 `0`）、`sort: Option<String>`（`"recommend"` / `"hot"`，默认 recommend）、`page_token: Option<String>`（首屏空）、`page_size: Option<i32>`（默认 10，上限 20）、`list_id: Option<String>`
- 返回：`Result<FeedPage, String>` —— `{list, pageToken, pageSize, hasMore, track:{requestId}}`
- 逻辑：`feed_credentials!` 取凭据 → `FeedService::fetch_feed`
- 关键点：`data.track.requestId` 是**埋点会话 ID**（客户端会把它塞进 `impression`/`click` 事件的 `item_request_id`），模型里保留但不上报埋点
- 前端调用方：`src/utils/feedService.ts`（`fetchSklandFeed`）→ `src/pages/media-feed.tsx`

### `get_skland_video_feed`
- 位置：feed.rs:94（async）
- 参数：`state`、`user_id: String`、`start_id: Option<String>`（**队尾那条的 `item.id`**；首屏传 `None` 不带该参数）、`page_size: Option<i32>`、`list_id: Option<String>`
- 返回：`Result<FeedPage, String>`；条目额外带 `hotComment`
- 逻辑：`FeedService::fetch_video_feed`（`GET /api/v2/video/rec/index`）
- ⚠️ **会话参数是 `listId`（驼峰）**，与推荐流 / 搜索的 `list_id`（下划线）不是同一个名 —— 混用会让服务端当成新会话
- ⚠️ 游标是 `startId`（内容 id），不是 `pageToken`；服务端何时返回 `hasMore=false` **未验证**
- 前端调用方：`src/utils/feedService.ts`（`fetchSklandVideoFeed`）→ `src/pages/media-feed.tsx`（详情里播完自动切下一条）

### `get_skland_feed_item`
- 位置：feed.rs:117（async）
- 参数：`state`、`user_id: String`、`item_id: String`
- 返回：`Result<FeedItemDetail, String>`
- 逻辑：`FeedService::fetch_item_detail`（`GET /api/v2/item?id={}&teenager=0`）
- 前端调用方：`src/utils/feedService.ts`（`fetchSklandFeedItem`）

### `get_skland_feed_comments`
- 位置：feed.rs:135（async）
- 参数：`state`、`user_id: String`、`item_id: String`、`sort_type: Option<String>`、`page_token: Option<String>`、`page_size: Option<i32>`、`list_id: Option<String>`
- 返回：`Result<FeedCommentPage, String>` —— 含 `total`
- 逻辑：`FeedService::fetch_comments`（`GET /api/v2/comment/list-by-item?itemId=&sortType=&pageToken=&pageSize=&listId=`）
- ⚠️ `sort_type` 只认 `hot` / `new`（`FeedCommentSort::parse`，未知值回退 hot）：传 `time` / `latest` 服务端回 400 `parsing field "sortType"`
- 前端调用方：`src/utils/feedService.ts`（`fetchSklandFeedComments`）

### `get_skland_feed_comment_replies`
- 位置：feed.rs:165（async）
- 参数：`state`、`user_id: String`、`comment_id: String`（**父评论 id**，不是帖子 id）、`page_token: Option<String>`、`page_size: Option<i32>`、`list_id: Option<String>`
- 返回：`Result<FeedReplyPage, String>`
- 逻辑：`FeedService::fetch_comment_replies`（`GET /web/v1/comment/list-by-topic?parentId=&parentKind=comment&sortType=3&pageToken=&pageSize=&listId=`）
- ⚠️ **楼中楼明细不在评论列表接口里**：`/api/v2/comment/list-by-item` 只给父评论的回复**计数**（`commentRts.commented`），`subComments` 恒为空。网页版端点 `parentKind=comment` 才返回明细（实测该帖 3 条，与计数一致）
- 回包信封与 App 不同（`{ meta, subMetas }` + 旧版 `format`/`textSlice` 正文），后端**原样透传**（`FeedReplyEntry.meta` 是 `serde_json::Value`），解析在 `src/types/feed.ts` 的 `commentEntries` / `commentDocument`
- 前端调用方：`src/utils/feedService.ts`（`fetchSklandFeedCommentReplies`）→ `src/components/feed/feed-detail-view.tsx`

### `get_skland_feed_games`
- 位置：feed.rs:189（async）
- 参数：`state`、`user_id: String`
- 返回：`Result<Vec<FeedGameEntry>, String>`
- 逻辑：`FeedService::fetch_games`（`GET /api/v1/game`），只取 `data.list[].game`
- 前端调用方：`src/utils/feedService.ts`（`fetchSklandFeedGames`）

### `get_skland_follow_feed`
- 位置：feed.rs:395（async）
- 参数：`state`、`user_id: String`、`page_token: Option<String>`（首屏空）、`page_size: Option<i32>`（默认 10，上限 10）
- 返回：`Result<FeedPage, String>` —— `{list, pageToken, pageSize, hasMore}`（⚠️ **没有** `track`）
- 逻辑：`feed_credentials!` 取凭据 → `FeedService::fetch_follow_feed`（`GET /api/v2/feed/index?pageSize=&pageToken=`）
- ⚠️ **与推荐流是不同端点**：推荐流走 `/api/v2/rec/index`（有 `gameId` / `cateId` / `sortType` / `list_id`），关注流走 `/api/v2/feed/index`（**只有** `pageSize` / `pageToken`）。两者响应逐字段同构，所以复用 `FeedPage` + 瀑布流
- ⚠️ `pageSize` 上限 **10**（`FOLLOW_FEED_PAGE_SIZE_MAX`）：传 11 服务端回 `code=10001 参数错误`
- ⚠️ **不要**给关注流加 `gameId` / `cateId`：服务端照单全收但**不生效**（返回的仍是全部分区内容）
- 前端调用方：`src/utils/feedService.ts`（`fetchSklandFollowFeed`）→ `src/pages/media-feed.tsx`（「关注」Tab）

### `get_skland_relations`
- 位置：feed.rs:430（async）
- 参数：`state`、`user_id: String`、`kind: Option<i32>`（1=我关注的人 / 2=粉丝 / 3=互关，默认 1）、`page_token: Option<String>`、`page_size: Option<i32>`（默认 10，上限 10）
- 返回：`Result<FeedRelationPage, String>` —— `{list:[{user,relation,userRts,im}], pageToken, pageSize, hasMore}`
- 逻辑：`feed_credentials!` 取凭据 → `SklandService::get_community_user_id`（`GET /api/v1/user` 拿**社区 id**）→ `FeedService::fetch_relations`（`GET /api/v1/relation/list?kind=&userId=&pageToken=&pageSize=`）
- 🔴 **主体 `userId` 必须是社区用户 id**（`/api/v1/user` 的 `data.user.id`，实测 `4718764`），**不是** `/web/v1/user` 的 `data.user.id`（那是 **imUid**，实测 `7345042541775`）。传错 → `code=10001`
- ⚠️ 本应用的账户 `user_id`（凭据存储键）**恰好**就是社区 id，但两个账号实测就不同 —— 所以命令内部**显式查一次**，不依赖那个巧合
- ⚠️ `pageSize` 上限 **10**（`RELATION_PAGE_SIZE_MAX`）；`pageToken` 是 base64 串，原样回传
- ⚠️ 条目的 `userRts` **只有 `follow` / `fans` 两个键**，与 `user/center` 的 `userRts`（7 个键）不是同一个结构
- 前端调用方：`src/utils/feedService.ts`（`fetchSklandRelations`）→ `src/components/feed/feed-relation-view.tsx`

### `get_skland_user_center`
- 位置：feed.rs:208（async）
- 参数：`state`、`user_id: String`、`uid: String`（**社区用户 ID**，即 `FeedUser.id`；不是 `share.link` 里的 `imUid`）
- 返回：`Result<FeedUserCenter, String>` —— 数据在 **`data.userInfo`** 下：`{user, userRts, relation, background?, share?}`
- 逻辑：`FeedService::fetch_user_center`（`GET /api/v1/user/center?uid=`）
- ⚠️ 字段陷阱：`userRts` 的键与内容侧 `itemRts` **不同**（`collect`/`comment` vs `collected`/`commented`）；发布数字段服务端叫 `pub`，模型里 `#[serde(rename = "pub")] pub_count`
- 前端调用方：`src/utils/feedService.ts`（`fetchSklandUserCenter`）→ `src/components/feed/feed-user-profile-view.tsx`

### `get_skland_user_items`
- 位置：feed.rs:226（async）
- 参数：`state`、`user_id: String`、`author_id: String`、`page_token: Option<String>`、`page_size: Option<i32>`
- 返回：`Result<FeedPage, String>` —— 条目多带 `game` / `cate` 内联引用
- 逻辑：`FeedService::fetch_user_items`（`GET /api/v2/user/item/list-v2?userId=&pageToken=&pageSize=`）
- ⚠️ `pageToken` 是**不透明字符串**（`NjQ1NDY4MSMx…`），不是 `"2"` `"3"`；且**没有** `list_id` 会话参数
- 前端调用方：`src/utils/feedService.ts`（`fetchSklandUserItems`）

### `get_skland_search_hot`
- 位置：feed.rs:255（async）
- 参数：`state`、`user_id: String`、`game_id: Option<i32>`（缺省 `SEARCH_ALL_GAMES` = **999**）
- 返回：`Result<Vec<FeedHotKeyword>, String>` —— `{keyword, icon}`；`icon` 1 = 普通热词 / 2 = 活动专题
- 逻辑：`FeedService::fetch_search_hot`（`GET /api/v1/search/hot?gameId=`）；响应是 `{list:[…]}`，没有额外包装
- ⚠️ 搜索的「全部游戏」是 **999**，推荐流的是 **0** —— 不能混用
- 前端调用方：`src/utils/feedService.ts`（`fetchSklandSearchHot`）

### `get_skland_search_suggestions`
- 位置：feed.rs:274（async）
- 参数：`state`、`user_id: String`、`keyword: String`
- 返回：`Result<Vec<String>, String>` —— **裸字符串数组**
- 逻辑：`FeedService::fetch_search_suggestions`（`GET /api/v1/search/suggestion?keyword=`，关键词百分号编码）。空关键词直接返回 `[]`，不发请求
- ⚠️ 抓包里两次联想都返回空 `list`，**非空响应的形状是推断的**
- 前端调用方：`src/utils/feedService.ts`（`fetchSklandSearchSuggestions`）

### `search_skland_feed`
- 位置：feed.rs:291（async）
- 参数：`state`、`user_id: String`、`keyword: String`、`game_id: Option<i32>`、`cate_id: Option<i32>`、`view_kind: Option<i32>`（0 = 不限）、`page_token: Option<String>`、`page_size: Option<i32>`、`list_id: Option<String>`
- 返回：`Result<FeedSearchPage, String>` —— 与 `FeedPage` 同构，多一个 `head` 聚合区
- 逻辑：`FeedService::search_items`（`GET /api/v2/search/item`）
- ⚠️ `page_size` **硬上限 10**（`SEARCH_PAGE_SIZE_MAX`）：传 20 服务端回 `code=10001 参数错误`，且会被归为参数错误后**不计入熔断、不重试**（见 `utils/api_health.rs` 的 `is_bad_request_error`）
- ⚠️ `keyword` 必须**百分号编码**，且编码后那一串就是 `sign` 的输入（先编码再拼串，不能拼完再整体编码）
- 前端调用方：`src/utils/feedService.ts`（`searchSklandFeed`）→ `src/components/feed/feed-search-view.tsx`

### `like_skland_feed_item`
- 位置：feed.rs:507（async）
- 参数：`state`、`user_id: String`、`item_id: String`、`on: bool`
- 返回：`Result<(), String>`
- 逻辑：`FeedService::set_like` —— `on=true` → `POST /api/v1/action/item/like`；`on=false` → `POST /api/v1/action/item/cancel-like`（body 都是 `{"itemId":"…"}`）
- ✅ **不是 toggle**（`F:\catch1` seq 180/182 实测）。成功只回 `{code:0}`，新状态由前端按 `on` 更新（乐观 + 失败回滚）
- ⚠️ 产生**真实**点赞，仅由用户点击触发
- 前端调用方：`src/utils/feedService.ts`（`setSklandFeedLike`）

### `collect_skland_feed_item`
- 位置：feed.rs:525（async）
- 参数：`state`、`user_id: String`、`item_id: String`、`on: bool`
- 返回：`Result<(), String>`
- 逻辑：`FeedService::set_collect` —— `on=true` → `POST /api/v1/action/trigger`；`on=false` → `POST /api/v1/action/cancel`（body 都是 `{"action":21,"objectId":"…"}`）
- `action=21` 是抓包实测的收藏码值（`ACTION_COLLECT` 常量）；其它码值未验证，不要猜
- 前端调用方：`src/utils/feedService.ts`（`setSklandFeedCollect`）

### `follow_skland_user`
- 位置：feed.rs:543（async）
- 参数：`state`、`user_id: String`、`target_user_id: String`、`on: bool`
- 返回：`Result<(), String>`
- 逻辑：`FeedService::set_follow`（`POST /api/v1/relation/change`）—— `on=true` → `{"kind":1,"userId"}` 关注；`on=false` → `{"kind":2,"userId"}` 取关（seq 173/178）
- ⚠️ **公开可见的关系变更**：对方会收到关注通知。成功后粉丝数的变化由前端本地 ±1（接口不回新计数）
- 其它 `kind` 码（粉丝回关 / 拉黑 / 特别关注）**未验证**
- 前端调用方：`src/utils/feedService.ts`（`setSklandUserFollow`）→ `src/components/feed/feed-user-profile-view.tsx`

### `submit_skland_feed_comment`
- 位置：feed.rs:568（async）
- 参数：`state`、`user_id: String`、`item_id: String`、`text: String`
- 返回：`Result<FeedComment, String>`（新建的评论，含 `id` / `createdAtTs`）
- 逻辑：`FeedService::submit_comment` → 用 `comment_document(text)` 构造类 Notion 富文本块（`replyToObjectKind: "item"`）→ `POST /api/v2/comment/submit`
- 只支持**纯文本**：加粗/表情/@提及 无抓包样本，未实现
- ⚠️ **公开发言**，文本立即出现在森空岛并被审核
- 前端调用方：`src/utils/feedService.ts`（`submitSklandFeedComment`）

### `get_skland_unread_count`
- 位置：feed.rs:329（async）
- 参数：`state`、`user_id: String`
- 返回：`Result<FeedUnreadCount, String>`
- 逻辑：`FeedService::fetch_unread_count` → `GET /api/v1/unread/count`（**无参数**）
- 响应分组：`reminderUnreadCount{liked,collected,replied}`、`relationUnreadCount{fans}`、`atUnreadCount{at}` 给**字符串数字**；`systemMessageUnreadCount` / `notificationUnreadCount` / `creatorMessageCount` / `incomeMessageUnreadCount` / `notificationActivityUnreadCount` / `notificationNewsCenterUnreadCount` **只给 `{hasMore}`**，没有条数
- `total` 是字符串数字；模型提供 `total_count()` 求和，首页铃铛角标**只用它**
- 模型用 `de_string_or_number` 反序列化，字符串/数字两种形态都能吃
- 前端调用方：`src/utils/feedService.ts`（`fetchSklandUnreadCount`）；`media-feed.tsx` 的 `refreshUnread`

### `get_skland_unread_latest`
- 位置：feed.rs:344（async）
- 参数：`state`、`user_id: String`
- 返回：`Result<FeedUnreadCount, String>`（与 `count` 同一个模型）
- 逻辑：`FeedService::fetch_unread_latest` → `GET /api/v1/unread/latest`
- 与 `count` **完全同构**，但每个分组多带 `latestMessage`（`FeedUnreadMessage`，含 `link` / `cover` / 活动时间窗）；代价相同，所以消息中心用这个
- 前端调用方：`src/utils/feedService.ts`（`fetchSklandUnreadLatest`）；`feed-notifications-view.tsx` 的互动段

### `get_skland_notification_activities`
- 位置：feed.rs:359（async）
- 参数：`state`、`user_id: String`、`game_id: Option<i32>`、`page_token: Option<String>`、`page_size: Option<i32>`
- 返回：`Result<FeedNotificationActivityPage, String>`
- 逻辑：`FeedService::fetch_notification_activities` → `GET /api/v1/notification/activity/list?pageSize=20[&gameId][&pageToken]`
- ⚠️ **`game_id` 缺省时不拼该参数**（= 全部）：抓包里「全部」那个请求本来就没有 `gameId`，硬塞 `0` 会走进后端的条件分支
- `pageSize` 上限 **20**（`NOTIFICATION_PAGE_SIZE_MAX`，超了服务端截断）
- `pageToken` 是 base64 的 JSON（`{status,startAtTs,mailboxId}`），**原样回传**，不要解码重编码
- 条目是 `{notification, assistant}`；`assistant.id` = `18` 森空岛泰拉信使公署（明日方舟）/ `20` 森空岛塔卫二勘测局（终末地）
- `notification.link` 形如 `skland://detail?id=<itemId>` 或 `skland://web?url=<encoded>`，解析见 `feed-notifications-view.tsx` 的 `parseNotificationLink`
- 前端调用方：`src/utils/feedService.ts`（`fetchSklandNotificationActivities`）；`feed-notifications-view.tsx` 的活动段

### `get_skland_collected_items`
- 位置：feed.rs:392（async）
- 参数：`state`、`user_id: String`、`page_token: Option<String>`、`page_size: Option<i32>`
- 返回：`Result<FeedPage, String>`
- 逻辑：`FeedService::fetch_collected_items` → `GET /api/v2/action/list?action=21&subjectId=<uid>&pageToken=&pageSize=`
- **我的收藏**。响应与 `rec/index` **完全同构**，所以直接复用 `FeedPage` 模型、`FeedCard` 与瀑布流
- `action=21` = 收藏**内容**（`41` 是收藏**合集**，见 `collect_skland_volume`）
- `pageSize` 保守 **10**（`COLLECTION_PAGE_SIZE_MAX`）—— 该系列端点上限不统一，取小不会报错
- 前端调用方：`src/utils/feedService.ts`（`fetchSklandCollectedItems`）；`feed-collection-view.tsx`

### `get_skland_user_volumes`
- 位置：feed.rs:415（async）
- 参数：`state`、`user_id: String`、`author_id: String`、`page_token: Option<String>`、`page_size: Option<i32>`
- 返回：`Result<FeedVolumePage, String>`
- 逻辑：`FeedService::fetch_user_volumes` → `GET /api/v2/item/volume/list?userId=<uid>&pageToken=&pageSize=`
- **某人（作者主页）的合集列表**；`pageSize` 上限 **20**（`VOLUME_PAGE_SIZE_MAX`）
- 条目 `FeedVolumeEntry` = `{volume, user, volumeRts, volumeRel, topItems}`；`volumeRts` 的 `collected` / `viewed` / `itemNumber` **全是字符串**
- ⚠️ `volume.Snapshots` 是**大写 S**，Rust 侧用 `#[serde(rename = "Snapshots", alias = "snapshots")]`，前端字段名是小写 `snapshots`
- `volume.cover` 的 `width` / `height` 是**数字**（与 `item` 封面的字符串不同），且没有 `size` / `format` / `infos`
- 前端调用方：`src/utils/feedService.ts`（`fetchSklandUserVolumes`）；`feed-user-profile-view.tsx` 的「合集」Tab

### `get_skland_volume_info`
- 位置：feed.rs:439（async）
- 参数：`state`、`user_id: String`、`volume_id: String`
- 返回：`Result<FeedVolumeDetail, String>`
- 逻辑：`FeedService::fetch_volume_info` → `GET /api/v2/item/volume/info?id=<volumeId>`
- ⚠️ **没有 `list` / `pageToken` 包装**：`data` 顶层直接是 `{volume, user, volumeRts, volumeRel, topItems}`
- `topItems` 在本批抓包里恒为空数组
- 前端调用方：`src/utils/feedService.ts`（`fetchSklandVolumeInfo`）；`feed-volume-view.tsx` 头部

### `get_skland_volume_items`
- 位置：feed.rs:454（async）
- 参数：`state`、`user_id: String`、`volume_id: String`、`page_token: Option<String>`、`page_size: Option<i32>`
- 返回：`Result<FeedPage, String>`
- 逻辑：`FeedService::fetch_volume_items` → `GET /api/v2/item/volume/items?volumeId=&sortType=1&getAll=false&pageToken=&pageSize=`
- 合集内条目，与 `rec/index` 同构 → 直接复用瀑布流；`pageSize` 上限 **20**
- 前端调用方：`src/utils/feedService.ts`（`fetchSklandVolumeItems`）；`feed-volume-view.tsx` 条目区

### `collect_skland_volume`
- 位置：feed.rs:479（async）
- 参数：`state`、`user_id: String`、`volume_id: String`、`on: bool`
- 返回：`Result<(), String>`
- 逻辑：**写**：`FeedService::set_volume_collect`。`on=true` → `POST /api/v1/action/trigger`，`on=false` → `POST /api/v1/action/cancel`，body 都是 `{action:41, objectId:<volumeId>}`
- ⚠️ **`action=41` 收藏合集，`action=21` 收藏内容**：两者都回 `{"code":0}`，混用**不会报错**，只会悄悄收藏错对象。后端因此分成 `ACTION_COLLECT_ITEM = 21` / `ACTION_COLLECT_VOLUME = 41` 两个常量
- 响应只回 `{code:0}` 不含新状态，前端乐观更新 + 失败回滚
- 前端调用方：`src/utils/feedService.ts`（`setSklandVolumeCollect`）；`feed-volume-view.tsx` 的收藏按钮

---

## src-tauri/src/commands/feed_web.rs

网页版 Feed 扩展命令。所有命令用 `creds!` 仅在取凭据期间持有
`AccountService` 锁，随后调用 `FeedWebService`；命令错误按现有 Feed 命令约定
映射为 `String`。协议来源及未端到端验证的写接口见
[`docs/feed_api.md` §15](../../../docs/feed_api.md)。

| 命令 | 位置 | 参数（除 `state`） | 服务 / 端点 | 返回 |
|---|---:|---|---|---|
| `get_skland_web_boards` | :21 | `user_id` | `fetch_web_boards` → `GET /web/v1/game` | `Vec<FeedWebGameEntry>` |
| `get_skland_live_nav` | :27 | `user_id` | `fetch_live_nav` → `GET /web/v1/live/nav` | `FeedLiveNav` |
| `get_skland_bulletins` | :33 | `user_id, game_id, cate_id?, subkind?` | `fetch_bulletins` → `/web/v1/bulletins/list` | `Vec<FeedBulletin>` |
| `get_skland_attitude_config` | :39 | `user_id` | `fetch_attitude_config` → `/web/v1/action/attitude/conf` | `Vec<FeedAttitudeConfig>` |
| `get_skland_category_feed` | :46 | `user_id, game_id, cate_id, sort_type?, content_category_id?, page_token?, page_size?, list_id?` | `fetch_category_feed` → `/web/v2/home/index` | `FeedPage` |
| `get_skland_web_recommend_feed` | :52 | `user_id, game_id, page_token?, page_size?, list_id?` | `fetch_recommend_feed` → `/web/v2/rec/index` | `FeedPage` |
| `get_skland_tag` / `get_skland_tag_feed` | :52 / :58 | `user_id, tag_id`; feed additionally has sort / cursor / size / list id | `fetch_tag` / `fetch_tag_feed` → `/web/v1/tag`, `/web/v2/tag/index` | `FeedTagDetail` / `FeedTagPage` |
| `follow_skland_tag` / `get_skland_hot_tags` | :64 / :70 | `user_id, tag_id, on`; or `user_id, game_id?` | `set_tag_follow` / `fetch_hot_tags` → `/web/v1/tag/relation`, `/web/v1/tag/hot/list` | `()` / `Value` |
| `get_skland_web_comments` | :77 | `user_id, parent_id, parent_kind?, sort_type?, only_poster_id?, page_token?, page_size?, list_id?` | `fetch_web_comments` → `/web/v1/comment/list-by-topic` | `FeedWebCommentPage` |
| `submit_skland_web_comment` | :83 | `user_id, draft` | `submit_web_comment` → `/web/v1/comment/post` | `Value` |
| `delete_skland_feed_comment` / `pin_skland_feed_comment` | :89 / :95 | `user_id, comment_id`; pin additionally `pinned` | `delete_comment` / `pin_comment` | `()` |
| `set_skland_comment_like` / `set_skland_feed_attitude` | :101 / :107 | `user_id, comment_id, on`; or `user_id, item_id, attitude_id, on` | `set_comment_like` / `set_item_attitude` | `()` |
| `block_skland_user` / `delete_skland_feed_item` | :113 / :119 | `user_id, target_user_id, black`; or `user_id, item_id` | `set_user_block` / `delete_item` | `()` |
| `search_skland_web` | :126 | `user_id, tab, keyword, sort_type?, view_kind?, page_token?, page_size?, list_id?` | `search_web` → item / guide / user / tag endpoints | `Value` |
| `search_skland_mention_users` | :132 | `user_id, keyword, page_token?, page_size?` | `search_mention_users` → `/web/v1/user/search` / `/web/v1/user/rec`（`kind=1`） | `Value` |
| `get_skland_user_collection` | :132 | `user_id, owner_id, page_token?, page_size?, list_id?` | `fetch_user_collection` → `/web/v2/action/collected-items` | `FeedPage` |
| `get_skland_creation_items` / `get_skland_creation_counts` | :138 / :144 | `user_id, audit_status?, view_kind?, page_number?, page_size?`; counts takes `view_kind?` | `/web/v2/creation/item/web-list` | `FeedPage` / `Value` |
| `get_skland_creation_detail` | :150 | `user_id, item_id` | `get_creation_detail` → `GET /web/v2/item` | `Value` |
| `upload_skland_image` | :156 | `user_id, data_url, file_name` | `upload_image` → `/web/v1/oss/sts`, then ticketed multipart upload | `FeedUploadedImage` |
| `save_skland_creation` | :162 | `user_id, draft, published, item_id?` | `save_creation` → `/web/v2/item/sub` or `/web/v2/item/upd` | `Value` |

评论正文与帖子编辑器使用不同序列化格式：评论是旧版 `format` + slices；作品正文
是 Redocx block-map document。序列化与校验测试位于 `feed_web_service.rs` 的 tests。

## `src-tauri/src/commands/cloud.rs`

**职责**：EndProtocol Cloud 的 IPC 门面（237 行 / 22 个命令）。除 `cloud_get_config` 为同步读取配置外，其余均为 async，统一把 `AppError` 经 `map_error` → `error_message` 转为单行 `String` 错误；服务本体见 [`services_cloud.md`](services_cloud.md)。`CloudState<'a> = State<'a, Arc<CloudService>>`。

| 命令 | 位置 | 参数（除 `state`） | 底层调用 | 返回 |
|---|---|---|---|---|
| `cloud_get_config` | :15 | — | `CloudService::get_config_payload` | `serde_json::Value`（同步，不失败） |
| `cloud_set_base_url` | :21 | `base_url` | `set_base_url` | `Result<Value, String>`（地址变化清除旧会话） |
| `cloud_health` | :30 | `base_url?` | `health`（可测临时地址，不要求登录） | `Result<Value, String>` |
| `cloud_register` | :39 | `email, password, display_name?, turnstile_token?` | `register` | `Result<Value, String>`（Turnstile `register` action） |
| `cloud_login` | :59 | `email, password, turnstile_token?` | `login` | `Result<Value, String>`（Turnstile `login` action） |
| `cloud_logout` | :73 | — | `logout` | `Result<Value, String>` |
| `cloud_me` | :79 | — | `me`（刷新缓存用户） | `Result<Value, String>` |
| `cloud_get_session_token` | :85 | — | `session_token`（当前会话令牌，未登录 null） | `Option<String>` |
| `cloud_update_me` | :91 | `display_name?, cloud_enabled?` | `update_me` | `Result<Value, String>` |
| `cloud_upload_avatar` | :105 | `data_base64, turnstile_token?` | `upload_avatar`（base64 解码为前端裁剪好的 256×256 JPEG，multipart 上传；401 清除会话；成功后刷新缓存用户） | `Result<Value, String>` |
| `cloud_remove_avatar` | :122 | — | `delete_avatar`（刷新缓存用户） | `Result<Value, String>` |
| `cloud_get_data` | :98 | — | `get_data` | `Result<Value, String>` |
| `cloud_upload_data` | :106 | `consent, consent_version, auto_sign_role_ids?, auto?` | `upload_data`（读取本地 `account_token_*` 后 `PUT /api/v1/data`；`auto = true` 时回填云端动态凭据并在无结构差异时返回 `{skipped:true}`） | `Result<Value, String>` |
| `cloud_delete_data` | :121 | — | `delete_data` | `Result<Value, String>` |
| `cloud_get_overview` | :127 | — | `overview` | `Result<Value, String>` |
| `cloud_list_roles` | :133 | `limit?, offset?, game?, status?, cloud_sign?, search?` | `list_roles` | `Result<Value, String>` |
| `cloud_update_role` | :157 | `role_key, cloud_sign` | `update_role` | `Result<Value, String>` |
| `cloud_sync_status` | :170 | — | `sync_status`（比较本地与云端差异） | `Result<Value, String>` |
| `cloud_sync_overwrite_local` | :176 | `account_service`（注入） | `sync_overwrite_local`，随后 `AccountService::clear_all_account_caches` | `Result<Value, String>` |
| `cloud_list_checkins` | :187 | `limit?, offset?, kind?, status?` | `list_checkins` | `Result<Value, String>` |
| `cloud_get_checkin` | :202 | `run_id` | `get_checkin` | `Result<Value, String>` |
| `cloud_gacha_roles` | :211 | — | `gacha_roles` | `Result<Value, String>` |
| `cloud_gacha_upload` | :217 | `role_key` | `gacha_upload` | `Result<Value, String>` |
| `cloud_gacha_download` | :226 | `role_key` | `gacha_download` | `Result<Value, String>` |
| `cloud_gacha_sync` | :238 | `role_key`、`preference` | `gacha_sync`（对比同步并覆盖较旧一方；`preference` 仅冲突/分歧时决定权威侧，歧义无偏好返回 `mode: "conflict"` 不写入） | `Result<Value, String>` |

**备注**：参数命名按 Tauri 约定使用 snake_case，前端 `cloudService.ts` 通过 `invoke(command, args)` 传入对应的 camelCase 键；22 个命令全部在 `lib.rs` 的 `generate_handler!` 中注册，`CloudService` 作为 `Arc<CloudService>` managed state 注入。管理员/浏览器控制台不提供上传入口，上传仅经 `cloud_upload_data`；覆盖本地的完整云端配置经 `cloud_sync_overwrite_local` 读取。

---

## 汇总

- 命令总数：**250 个唯一命令**（含 `cloud.rs` 18 个、`feed_web.rs` 26 个；271 处 `#[tauri::command]` 定义含平台 `cfg` 重复项，按名称去重）。IPC 对照见 [ipc_index.md](../ipc_index.md)。
- 事件 emit：`launcher-progress`（launcher.rs）、`download-progress`（updater.rs）。
- 关键配置键：`account_token_*`（含 `cred`/`token`/`hytoken`/`device_token`/`roles[]`/`user_info`；`roles[]` 内含 `bindingUid` 与 `u8Authorized`）、`selected_account_id`、`card_settings.{card_id}`、`tray_user_info`、`proxy_config`（代理设置，写入后同步刷新全局代理缓存）、`cloud_config`（自托管地址）与 `cloud_session`（云端会话，`token` 为机密），以及前端侧的 `system_resource_defaults` / `todo_lists` / `todo_defaults`（经 config 命令读写）；相关本地文件：`gacha_avatar_map.json`、`total.json`、`backgrounds/bg.webp`。
- 主要状态（managed state）：`Arc<std::sync::Mutex<ConfigService>>`（config/tray/proxy 直接用）、`Arc<tokio::sync::Mutex<AccountService>>`（account/attendance/card_config/gacha）、`Arc<CloudService>`（cloud）、`Arc<GachaService>`、`Arc<GameLauncherService>`（无外层锁，长任务由内部 `write_gate` 串行）、`Arc<std::sync::Mutex<SystemResourceService>>`（见 `lib.rs` 的 `setup`）。
