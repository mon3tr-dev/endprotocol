//! 森空岛首页媒体推送（推荐流）命令
//!
//! 读：推荐流 / 视频连播流 / 内容详情 / 评论列表 / 游戏列表 /
//! 作者主页 / 作者作品 / 搜索（热词 / 联想 / 结果）/
//! 未读计数 / 活动中心 / 我的收藏 / 作者合集。
//! 写：点赞 / 收藏 / 关注 / 发表评论 / 收藏合集。
//!
//! **写操作会在森空岛账号上产生真实副作用**（点赞、收藏、关注、公开发言）。
//! 前端必须由用户显式点击触发，不得在加载、滚动、自动刷新时调用。
//!
//! # 写操作为什么带 `on` 参数
//!
//! `F:\catch1`（2026-12-08）抓包证明点赞/收藏/关注**各有独立的正向与取消
//! 端点**，不是 toggle（详见 `services/feed_service.rs` 的模块注释）。所以每个
//! 写命令都收一个显式的目标状态 `on`，由后端决定打哪个端点 —— 界面状态与
//! 服务端状态不会因为「重试又把方向翻回去」而错位。
//!
//! 返回类型统一 `Result<T, String>`：`AppError` 没有 `Serialize`，
//! 全仓所有命令都是 `.map_err(|e| e.to_string())` 的形态。

use std::sync::Arc;

use tauri::State;
use tokio::sync::Mutex;

use crate::log_debug;
use crate::models::feed::{
    FeedComment, FeedCommentPage, FeedGameEntry, FeedHotKeyword, FeedItemDetail,
    FeedNotificationActivityPage, FeedPage, FeedRelationPage, FeedReplyPage, FeedSearchPage,
    FeedUnreadCount, FeedUserCenter, FeedVolumeDetail, FeedVolumePage,
};
use crate::services::account_service::AccountService;
use crate::services::feed_service::{
    FeedCommentSort, FeedRequest, FeedService, FeedSort, SearchRequest, VideoFeedRequest,
    DEFAULT_PAGE_SIZE, RELATION_LIST_FOLLOW, SEARCH_ALL_GAMES,
};

/// 把「锁内取凭据」这一步抽出来。
///
/// 锁只包住取凭据，**网络请求前必须放开** —— 持锁跨 await 会把整个账户服务卡死。
macro_rules! feed_credentials {
    ($state:expr, $user_id:expr) => {{
        let service = $state.lock().await;
        let (cred, token) = service
            .skland_credentials_for_feed(&$user_id)
            .await
            .map_err(|error| error.to_string())?;
        (service.skland_service().clone(), cred, token)
    }};
}

/// 拉取森空岛首页推荐流（一页）。
///
/// - `page_token`：首屏传 `None` 或空串；后续把上一页返回的 `pageToken` 原样回传。
/// - `list_id`：一次「推荐会话」的随机 UUID。下拉刷新时传 `None` 让后端新生成，
///   翻页时应复用**同一个**值（否则会被服务端当成新会话）。
#[tauri::command]
pub async fn get_skland_feed(
    state: State<'_, Arc<Mutex<AccountService>>>,
    user_id: String,
    game_id: Option<i32>,
    cate_id: Option<i32>,
    sort: Option<String>,
    page_token: Option<String>,
    page_size: Option<i32>,
    list_id: Option<String>,
) -> Result<FeedPage, String> {
    let (skland, cred, token) = feed_credentials!(state, user_id);

    let request = FeedRequest {
        game_id: game_id.unwrap_or(0),
        cate_id: cate_id.unwrap_or(0),
        sort: FeedSort::parse(sort.as_deref().unwrap_or("recommend")),
        page_token: page_token.unwrap_or_default(),
        page_size: page_size.unwrap_or(DEFAULT_PAGE_SIZE),
        list_id,
    };

    FeedService::fetch_feed(&skland, &cred, &token, request)
        .await
        .map_err(|error| error.to_string())
}

/// 拉取森空岛**视频连播流**（一页）——「从一个视频接着往下自动播」。
///
/// # 与 `get_skland_feed` 的区别
///
/// - 游标是 `start_id`（**当前/队尾那条内容的 id**），不是 `page_token`。
/// - 会话参数是 `listId`（驼峰），首屏传 `None` 让后端生成，翻页复用同一个。
/// - 条目额外带 `hotComment`（可直接当「首条热评」展示）。
///
/// 首屏必须传 `start_id=None`：服务端会从当前推荐语境直接起推。
#[tauri::command]
pub async fn get_skland_video_feed(
    state: State<'_, Arc<Mutex<AccountService>>>,
    user_id: String,
    start_id: Option<String>,
    page_size: Option<i32>,
    list_id: Option<String>,
) -> Result<FeedPage, String> {
    let (skland, cred, token) = feed_credentials!(state, user_id);

    let request = VideoFeedRequest {
        start_id,
        page_size: page_size.unwrap_or(DEFAULT_PAGE_SIZE),
        list_id,
        ..Default::default()
    };

    FeedService::fetch_video_feed(&skland, &cred, &token, request)
        .await
        .map_err(|error| error.to_string())
}

/// 拉取单条内容的详情（正文富文本 + 热门评论）。
#[tauri::command]
pub async fn get_skland_feed_item(
    state: State<'_, Arc<Mutex<AccountService>>>,
    user_id: String,
    item_id: String,
) -> Result<FeedItemDetail, String> {
    log_debug!("get_skland_feed_item: item_id={}", item_id);
    let (skland, cred, token) = feed_credentials!(state, user_id);

    FeedService::fetch_item_detail(&skland, &cred, &token, &item_id)
        .await
        .map_err(|error| error.to_string())
}

/// 拉取评论列表（一页）。
///
/// `list_id` 是「这次进入详情页」的会话标识：同一详情页内翻页必须复用同一个值，
/// 传 `None` 会新生成一个（跨页就不再是同一会话了，只在首次进入时这样做）。
#[tauri::command]
pub async fn get_skland_feed_comments(
    state: State<'_, Arc<Mutex<AccountService>>>,
    user_id: String,
    item_id: String,
    sort_type: Option<String>,
    page_token: Option<String>,
    page_size: Option<i32>,
    list_id: Option<String>,
) -> Result<FeedCommentPage, String> {
    let (skland, cred, token) = feed_credentials!(state, user_id);

    FeedService::fetch_comments(
        &skland,
        &cred,
        &token,
        &item_id,
        FeedCommentSort::parse(sort_type.as_deref()),
        page_token.as_deref().unwrap_or(""),
        page_size.unwrap_or(DEFAULT_PAGE_SIZE),
        list_id.as_deref(),
    )
    .await
    .map_err(|error| error.to_string())
}

/// 拉取某条评论下的**楼中楼**（回复明细）。
///
/// App 的评论列表只给父评论的回复**计数**（`commentRts.commented`），
/// 回复明细要走网页版端点（`parentKind=comment`）。
#[tauri::command]
pub async fn get_skland_feed_comment_replies(
    state: State<'_, Arc<Mutex<AccountService>>>,
    user_id: String,
    comment_id: String,
    page_token: Option<String>,
    page_size: Option<i32>,
    list_id: Option<String>,
) -> Result<FeedReplyPage, String> {
    let (skland, cred, token) = feed_credentials!(state, user_id);

    FeedService::fetch_comment_replies(
        &skland,
        &cred,
        &token,
        &comment_id,
        page_token.as_deref().unwrap_or(""),
        page_size.unwrap_or(DEFAULT_PAGE_SIZE),
        list_id.as_deref(),
    )
    .await
    .map_err(|error| error.to_string())
}
/// 拉取森空岛游戏列表（推荐流筛选用：`gameId=0` 全部 / 1 明日方舟 / 3 终末地 …）。
#[tauri::command]
pub async fn get_skland_feed_games(
    state: State<'_, Arc<Mutex<AccountService>>>,
    user_id: String,
) -> Result<Vec<FeedGameEntry>, String> {
    let (skland, cred, token) = feed_credentials!(state, user_id);

    FeedService::fetch_games(&skland, &cred, &token)
        .await
        .map_err(|error| error.to_string())
}

// ---------------------------------------------------------------------------
// 作者主页 / 作者作品
// ---------------------------------------------------------------------------

/// 拉取某个森空岛用户的主页（昵称 / 头像 / 简介 / 等级 / 获赞·粉丝数 / 是否已关注）。
///
/// 响应主体在 `data.userInfo` 里，已由 [`FeedUserCenter`] 建模。
#[tauri::command]
pub async fn get_skland_user_center(
    state: State<'_, Arc<Mutex<AccountService>>>,
    user_id: String,
    uid: String,
) -> Result<FeedUserCenter, String> {
    log_debug!("get_skland_user_center: uid={}", uid);
    let (skland, cred, token) = feed_credentials!(state, user_id);

    FeedService::fetch_user_center(&skland, &cred, &token, &uid)
        .await
        .map_err(|error| error.to_string())
}

/// 拉取某作者的作品列表（一页）。
///
/// `page_token` 是不透明字符串（抓包里形如 `NjQ1NDY4MSMxNzkzODYwNzQz`），
/// 首屏传 `None`，后续把上一页的 `pageToken` 原样回传。
#[tauri::command]
pub async fn get_skland_user_items(
    state: State<'_, Arc<Mutex<AccountService>>>,
    user_id: String,
    author_id: String,
    page_token: Option<String>,
    page_size: Option<i32>,
) -> Result<FeedPage, String> {
    let (skland, cred, token) = feed_credentials!(state, user_id);

    FeedService::fetch_user_items(
        &skland,
        &cred,
        &token,
        &author_id,
        page_token.as_deref().unwrap_or(""),
        page_size.unwrap_or(DEFAULT_PAGE_SIZE),
    )
    .await
    .map_err(|error| error.to_string())
}

// ---------------------------------------------------------------------------
// 搜索（热词 / 联想 / 结果）
// ---------------------------------------------------------------------------

/// 拉取搜索热词。
///
/// `game_id` 传 `None` 表示「全部游戏」（后端会用 999 —— 注意**不是**推荐流的 0）。
#[tauri::command]
pub async fn get_skland_search_hot(
    state: State<'_, Arc<Mutex<AccountService>>>,
    user_id: String,
    game_id: Option<i32>,
) -> Result<Vec<FeedHotKeyword>, String> {
    let (skland, cred, token) = feed_credentials!(state, user_id);

    FeedService::fetch_search_hot(
        &skland,
        &cred,
        &token,
        game_id.unwrap_or(SEARCH_ALL_GAMES),
    )
    .await
    .map_err(|error| error.to_string())
}

/// 拉取搜索联想词。`keyword` 为空时直接返回空列表（不发请求）。
#[tauri::command]
pub async fn get_skland_search_suggestions(
    state: State<'_, Arc<Mutex<AccountService>>>,
    user_id: String,
    keyword: String,
) -> Result<Vec<String>, String> {
    let (skland, cred, token) = feed_credentials!(state, user_id);

    FeedService::fetch_search_suggestions(&skland, &cred, &token, &keyword)
        .await
        .map_err(|error| error.to_string())
}

/// 搜索内容（一页）。
///
/// - `page_token` 首屏传 `None`；后续回传上一页的 `pageToken`（`"2"` `"3"` …）。
/// - `list_id` 是这次搜索会话的 UUID：翻页必须复用同一个。
#[tauri::command]
pub async fn search_skland_feed(
    state: State<'_, Arc<Mutex<AccountService>>>,
    user_id: String,
    keyword: String,
    game_id: Option<i32>,
    cate_id: Option<i32>,
    view_kind: Option<i32>,
    page_token: Option<String>,
    page_size: Option<i32>,
    list_id: Option<String>,
) -> Result<FeedSearchPage, String> {
    let (skland, cred, token) = feed_credentials!(state, user_id);

    let request = SearchRequest {
        game_id: game_id.unwrap_or(0),
        cate_id: cate_id.unwrap_or(0),
        view_kind: view_kind.unwrap_or(0),
        page_token: page_token.unwrap_or_default(),
        page_size: page_size.unwrap_or(DEFAULT_PAGE_SIZE),
        keyword,
        list_id,
        ..Default::default()
    };

    FeedService::search_items(&skland, &cred, &token, request)
        .await
        .map_err(|error| error.to_string())
}

// ---------------------------------------------------------------------------
// 消息中心（未读计数 / 最新消息 / 活动中心）
// ---------------------------------------------------------------------------

/// 未读计数（无参数）。
///
/// 用于首页右上角的「有没有新消息」提示：只关心 `total` 与几个分组的 `hasMore`，
/// 不要为此铺开 10 个数字。
#[tauri::command]
pub async fn get_skland_unread_count(
    state: State<'_, Arc<Mutex<AccountService>>>,
    user_id: String,
) -> Result<FeedUnreadCount, String> {
    let (skland, cred, token) = feed_credentials!(state, user_id);

    FeedService::fetch_unread_count(&skland, &cred, &token)
        .await
        .map_err(|error| error.to_string())
}

/// 未读计数 + 每个分组的最新一条消息。
///
/// 与 [`get_skland_unread_count`] 结构一致，只是分组里多带 `latestMessage`。
#[tauri::command]
pub async fn get_skland_unread_latest(
    state: State<'_, Arc<Mutex<AccountService>>>,
    user_id: String,
) -> Result<FeedUnreadCount, String> {
    let (skland, cred, token) = feed_credentials!(state, user_id);

    FeedService::fetch_unread_latest(&skland, &cred, &token)
        .await
        .map_err(|error| error.to_string())
}

/// 活动中心列表（一页）。
///
/// `game_id` 传 `None` 表示「全部游戏」（抓包里就不带这个参数）。
#[tauri::command]
pub async fn get_skland_notification_activities(
    state: State<'_, Arc<Mutex<AccountService>>>,
    user_id: String,
    game_id: Option<i32>,
    page_token: Option<String>,
    page_size: Option<i32>,
) -> Result<FeedNotificationActivityPage, String> {
    log_debug!(
        "get_skland_notification_activities: game_id={:?}",
        game_id
    );
    let (skland, cred, token) = feed_credentials!(state, user_id);

    FeedService::fetch_notification_activities(
        &skland,
        &cred,
        &token,
        game_id,
        page_token.as_deref().unwrap_or(""),
        page_size.unwrap_or(DEFAULT_PAGE_SIZE),
    )
    .await
    .map_err(|error| error.to_string())
}

// ---------------------------------------------------------------------------
// 关注流 / 关注列表
// ---------------------------------------------------------------------------

/// **关注流**（我关注的人发的内容，一页）。
///
/// 对应官方网页版的「关注」Tab（`feed.getFollowFeedList`），端点是
/// `GET /api/v2/feed/index` —— **不是**推荐流的 `rec/index`。
///
/// ⚠️ 没有 `list_id` 会话参数（官方网页版也不传），翻页只靠 `pageToken`。
/// ⚠️ `pageSize` 上限 10（后端 `FOLLOW_FEED_PAGE_SIZE_MAX` 会夹）。
#[tauri::command]
pub async fn get_skland_follow_feed(
    state: State<'_, Arc<Mutex<AccountService>>>,
    user_id: String,
    page_token: Option<String>,
    page_size: Option<i32>,
) -> Result<FeedPage, String> {
    let (skland, cred, token) = feed_credentials!(state, user_id);

    FeedService::fetch_follow_feed(
        &skland,
        &cred,
        &token,
        page_token.as_deref().unwrap_or(""),
        page_size.unwrap_or(DEFAULT_PAGE_SIZE),
    )
    .await
    .map_err(|error| error.to_string())
}

/// **关注 / 粉丝列表**（一页，`GET /api/v1/relation/list`）。
///
/// `kind`：1 = 我关注的人、2 = 关注我的人（粉丝）、3 = 互相关注。
///
/// # ⚠️ 关系列表的主体是**社区用户 id**，不是账户 userId
///
/// `relation/list` 要的 `userId` 是森空岛**社区**用户 id（`/api/v1/user` 的
/// `data.user.id`，实测 `4718764`），而 `/web/v1/user` 返回的 `data.user.id`
/// 是 **imUid**（实测 `7345042541775`）—— 两者**不能互换**：把 imUid 传进去
/// 会拿到 `code=10001`。
///
/// 本应用的账户 `user_id`（凭据存储键）来自 `generate_cred_by_code` 的
/// `userId`，它**恰好**就是社区 id —— 但「恰好相同」不能当作契约
/// （两个账号实测就不同）。所以这里**显式查一次** `/api/v1/user`，
/// 不依赖那个巧合。
#[tauri::command]
pub async fn get_skland_relations(
    state: State<'_, Arc<Mutex<AccountService>>>,
    user_id: String,
    kind: Option<i32>,
    page_token: Option<String>,
    page_size: Option<i32>,
) -> Result<FeedRelationPage, String> {
    let (skland, cred, token) = feed_credentials!(state, user_id);

    // 关系列表的主体 = 我自己的**社区 id**。
    let community_id = skland
        .get_community_user_id(&cred, &token)
        .await
        .map_err(|error| error.to_string())?;

    FeedService::fetch_relations(
        &skland,
        &cred,
        &token,
        kind.unwrap_or(RELATION_LIST_FOLLOW),
        &community_id,
        page_token.as_deref().unwrap_or(""),
        page_size.unwrap_or(DEFAULT_PAGE_SIZE),
    )
    .await
    .map_err(|error| error.to_string())
}

// ---------------------------------------------------------------------------
// 我的收藏 / 合集
// ---------------------------------------------------------------------------

/// 我的收藏列表（一页，`action=21`）。
///
/// 响应与推荐流同构，前端可直接复用卡片与瀑布流。
#[tauri::command]
pub async fn get_skland_collected_items(
    state: State<'_, Arc<Mutex<AccountService>>>,
    user_id: String,
    page_token: Option<String>,
    page_size: Option<i32>,
) -> Result<FeedPage, String> {
    let (skland, cred, token) = feed_credentials!(state, user_id);

    // subjectId 就是**当前登录账号自己**的 uid：收藏列表是「我收藏了什么」。
    FeedService::fetch_collected_items(
        &skland,
        &cred,
        &token,
        &user_id,
        page_token.as_deref().unwrap_or(""),
        page_size.unwrap_or(DEFAULT_PAGE_SIZE),
    )
    .await
    .map_err(|error| error.to_string())
}

/// 某个用户的合集列表（一页）。
#[tauri::command]
pub async fn get_skland_user_volumes(
    state: State<'_, Arc<Mutex<AccountService>>>,
    user_id: String,
    author_id: String,
    page_token: Option<String>,
    page_size: Option<i32>,
) -> Result<FeedVolumePage, String> {
    log_debug!("get_skland_user_volumes: author_id={}", author_id);
    let (skland, cred, token) = feed_credentials!(state, user_id);

    FeedService::fetch_user_volumes(
        &skland,
        &cred,
        &token,
        &author_id,
        page_token.as_deref().unwrap_or(""),
        page_size.unwrap_or(DEFAULT_PAGE_SIZE),
    )
    .await
    .map_err(|error| error.to_string())
}

/// 合集详情（封面 / 标题 / 正文 / 作者 / 计数 / 我是否已收藏）。
#[tauri::command]
pub async fn get_skland_volume_info(
    state: State<'_, Arc<Mutex<AccountService>>>,
    user_id: String,
    volume_id: String,
) -> Result<FeedVolumeDetail, String> {
    log_debug!("get_skland_volume_info: volume_id={}", volume_id);
    let (skland, cred, token) = feed_credentials!(state, user_id);

    FeedService::fetch_volume_info(&skland, &cred, &token, &volume_id)
        .await
        .map_err(|error| error.to_string())
}

/// 合集内的条目（一页），结构与推荐流一致。
#[tauri::command]
pub async fn get_skland_volume_items(
    state: State<'_, Arc<Mutex<AccountService>>>,
    user_id: String,
    volume_id: String,
    page_token: Option<String>,
    page_size: Option<i32>,
) -> Result<FeedPage, String> {
    let (skland, cred, token) = feed_credentials!(state, user_id);

    FeedService::fetch_volume_items(
        &skland,
        &cred,
        &token,
        &volume_id,
        page_token.as_deref().unwrap_or(""),
        page_size.unwrap_or(DEFAULT_PAGE_SIZE),
    )
    .await
    .map_err(|error| error.to_string())
}

/// 收藏 / 取消收藏**合集**（`action=41`，显式定向）。
///
/// ⚠️ 与 [`collect_skland_feed_item`] 的 21 不是同一个码，混用会收藏错对象。
#[tauri::command]
pub async fn collect_skland_volume(
    state: State<'_, Arc<Mutex<AccountService>>>,
    user_id: String,
    volume_id: String,
    on: bool,
) -> Result<(), String> {
    log_debug!("collect_skland_volume: volume_id={}, on={}", volume_id, on);
    let (skland, cred, token) = feed_credentials!(state, user_id);

    FeedService::set_volume_collect(&skland, &cred, &token, &volume_id, on)
        .await
        .map_err(|error| error.to_string())
}

// ---------------------------------------------------------------------------
// 写操作（点赞 / 收藏 / 关注 / 评论）
//
// ⚠️ 这四个命令会在森空岛账号上产生**真实的、公开可见的副作用**。
// 前端必须由用户显式点击触发；不得在加载/滚动/自动刷新时调用。
// ---------------------------------------------------------------------------

/// 点赞 / 取消点赞（显式定向）。
///
/// 抓包实测是两个端点：`on=true` → `action/item/like`，
/// `on=false` → `action/item/cancel-like`。**不是** toggle。
///
/// 返回 `()`：响应体只含 `code`/`message`，不含新计数。
#[tauri::command]
pub async fn like_skland_feed_item(
    state: State<'_, Arc<Mutex<AccountService>>>,
    user_id: String,
    item_id: String,
    on: bool,
) -> Result<(), String> {
    log_debug!("like_skland_feed_item: item_id={}, on={}", item_id, on);
    let (skland, cred, token) = feed_credentials!(state, user_id);

    FeedService::set_like(&skland, &cred, &token, &item_id, on)
        .await
        .map_err(|error| error.to_string())
}

/// 收藏 / 取消收藏（显式定向，`action=21`）。
///
/// `on=true` → `action/trigger`，`on=false` → `action/cancel`。
#[tauri::command]
pub async fn collect_skland_feed_item(
    state: State<'_, Arc<Mutex<AccountService>>>,
    user_id: String,
    item_id: String,
    on: bool,
) -> Result<(), String> {
    log_debug!("collect_skland_feed_item: item_id={}, on={}", item_id, on);
    let (skland, cred, token) = feed_credentials!(state, user_id);

    FeedService::set_collect(&skland, &cred, &token, &item_id, on)
        .await
        .map_err(|error| error.to_string())
}

/// 关注 / 取关某个森空岛用户（`relation/change`，`kind=1` 关注 / `kind=2` 取关）。
///
/// ⚠️ **公开可见的关系变更**：对方会收到关注通知。
#[tauri::command]
pub async fn follow_skland_user(
    state: State<'_, Arc<Mutex<AccountService>>>,
    user_id: String,
    target_user_id: String,
    on: bool,
) -> Result<(), String> {
    log_debug!(
        "follow_skland_user: target={}, on={}",
        target_user_id,
        on
    );
    let (skland, cred, token) = feed_credentials!(state, user_id);

    FeedService::set_follow(&skland, &cred, &token, &target_user_id, on)
        .await
        .map_err(|error| error.to_string())
}

/// 发表评论（直接评论内容，非回复）。
///
/// 返回新建的评论对象（含 `id` / `createdAtTs`），前端可直接插到列表顶部，
/// 不必整页重拉。
///
/// ⚠️ **公开发言**：文本会立刻出现在森空岛，且平台有审核。
#[tauri::command]
pub async fn submit_skland_feed_comment(
    state: State<'_, Arc<Mutex<AccountService>>>,
    user_id: String,
    item_id: String,
    text: String,
) -> Result<FeedComment, String> {
    log_debug!("submit_skland_feed_comment: item_id={}", item_id);
    let (skland, cred, token) = feed_credentials!(state, user_id);

    FeedService::submit_comment(&skland, &cred, &token, &item_id, &text)
        .await
        .map_err(|error| error.to_string())
}
