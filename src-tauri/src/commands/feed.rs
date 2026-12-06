//! 森空岛首页媒体推送（推荐流）命令
//!
//! 读：推荐流 / 内容详情 / 评论列表 / 游戏列表。
//! 写：点赞 / 收藏 / 发表评论。
//!
//! **写操作会在森空岛账号上产生真实副作用**（点赞、收藏、公开发言）。
//! 前端必须由用户显式点击触发，不得在加载、滚动、自动刷新时调用。
//!
//! 返回类型统一 `Result<T, String>`：`AppError` 没有 `Serialize`，
//! 全仓 172 个命令都是 `.map_err(|e| e.to_string())` 的形态。

use std::sync::Arc;

use tauri::State;
use tokio::sync::Mutex;

use crate::log_debug;
use crate::models::feed::{FeedComment, FeedCommentPage, FeedGameEntry, FeedItemDetail, FeedPage};
use crate::services::account_service::AccountService;
use crate::services::feed_service::{FeedRequest, FeedService, FeedSort};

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
    // 锁只包住「取凭据」，网络请求前必须放开 —— 持锁跨 await 会把整个账户服务卡死。
    let (skland, cred, token) = {
        let service = state.lock().await;
        let (cred, token) = service
            .skland_credentials_for_feed(&user_id)
            .await
            .map_err(|error| error.to_string())?;
        (service.skland_service().clone(), cred, token)
    };

    let request = FeedRequest {
        game_id: game_id.unwrap_or(0),
        cate_id: cate_id.unwrap_or(0),
        sort: FeedSort::parse(sort.as_deref().unwrap_or("recommend")),
        page_token: page_token.unwrap_or_default(),
        page_size: page_size.unwrap_or(crate::services::feed_service::DEFAULT_PAGE_SIZE),
        list_id,
    };

    FeedService::fetch_feed(&skland, &cred, &token, request)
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

    let (skland, cred, token) = {
        let service = state.lock().await;
        let (cred, token) = service
            .skland_credentials_for_feed(&user_id)
            .await
            .map_err(|error| error.to_string())?;
        (service.skland_service().clone(), cred, token)
    };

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
    page_token: Option<String>,
    page_size: Option<i32>,
    list_id: Option<String>,
) -> Result<FeedCommentPage, String> {
    let (skland, cred, token) = {
        let service = state.lock().await;
        let (cred, token) = service
            .skland_credentials_for_feed(&user_id)
            .await
            .map_err(|error| error.to_string())?;
        (service.skland_service().clone(), cred, token)
    };

    FeedService::fetch_comments(
        &skland,
        &cred,
        &token,
        &item_id,
        page_token.as_deref().unwrap_or(""),
        page_size.unwrap_or(crate::services::feed_service::DEFAULT_PAGE_SIZE),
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
    let (skland, cred, token) = {
        let service = state.lock().await;
        let (cred, token) = service
            .skland_credentials_for_feed(&user_id)
            .await
            .map_err(|error| error.to_string())?;
        (service.skland_service().clone(), cred, token)
    };

    FeedService::fetch_games(&skland, &cred, &token)
        .await
        .map_err(|error| error.to_string())
}

// ---------------------------------------------------------------------------
// 写操作（点赞 / 收藏 / 评论）
//
// ⚠️ 这三个命令会在森空岛账号上产生**真实的、公开可见的副作用**。
// 前端必须由用户显式点击触发；不得在加载/滚动/自动刷新时调用。
// ---------------------------------------------------------------------------

/// 点赞 / 取消点赞（切换式）。
///
/// `action/item/like` 是 toggle：同一个 itemId 再调一次就是取消。
/// 因此**没有** `liked` 参数 —— 服务端自己翻转，前端只需在成功后把
/// `itemRel.like` 取反、`itemRts.liked` ±1。
///
/// 返回 `()`：响应体只含 `code`/`message`，不含新计数。
#[tauri::command]
pub async fn like_skland_feed_item(
    state: State<'_, Arc<Mutex<AccountService>>>,
    user_id: String,
    item_id: String,
) -> Result<(), String> {
    log_debug!("like_skland_feed_item: item_id={}", item_id);

    let (skland, cred, token) = {
        let service = state.lock().await;
        let (cred, token) = service
            .skland_credentials_for_feed(&user_id)
            .await
            .map_err(|error| error.to_string())?;
        (service.skland_service().clone(), cred, token)
    };

    FeedService::toggle_like(&skland, &cred, &token, &item_id)
        .await
        .map_err(|error| error.to_string())
}

/// 收藏 / 取消收藏（切换式，`action=21`）。
///
/// 同 [`like_skland_feed_item`]：toggle 语义，成功后前端把
/// `itemRel.collect` 取反、`itemRts.collected` ±1。
#[tauri::command]
pub async fn collect_skland_feed_item(
    state: State<'_, Arc<Mutex<AccountService>>>,
    user_id: String,
    item_id: String,
) -> Result<(), String> {
    log_debug!("collect_skland_feed_item: item_id={}", item_id);

    let (skland, cred, token) = {
        let service = state.lock().await;
        let (cred, token) = service
            .skland_credentials_for_feed(&user_id)
            .await
            .map_err(|error| error.to_string())?;
        (service.skland_service().clone(), cred, token)
    };

    FeedService::toggle_collect(&skland, &cred, &token, &item_id)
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

    let (skland, cred, token) = {
        let service = state.lock().await;
        let (cred, token) = service
            .skland_credentials_for_feed(&user_id)
            .await
            .map_err(|error| error.to_string())?;
        (service.skland_service().clone(), cred, token)
    };

    FeedService::submit_comment(&skland, &cred, &token, &item_id, &text)
        .await
        .map_err(|error| error.to_string())
}
