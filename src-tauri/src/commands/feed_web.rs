//! 网页版 Feed 扩展的 Tauri 命令。所有写命令只由用户显式点击触发。
use std::sync::Arc;
use tauri::State;
use tokio::sync::Mutex;
use serde_json::Value;
use crate::models::feed::FeedPage;
use crate::models::feed_web::*;
use crate::services::account_service::AccountService;
use crate::services::feed_web_service::{FeedWebService, OptionalId};

macro_rules! creds {
    ($state:expr, $uid:expr) => {{
        let service = $state.lock().await;
        let (cred, token) = service.skland_credentials_for_feed(&$uid).await.map_err(|e| e.to_string())?;
        let skland = service.skland_service().clone();
        (skland, cred, token)
    }};
}

#[tauri::command]
pub async fn get_skland_web_boards(state: State<'_, Arc<Mutex<AccountService>>>, user_id: String) -> Result<Vec<FeedWebGameEntry>, String> {
    let (skland, cred, token) = creds!(state, user_id);
    FeedWebService::fetch_web_boards(&skland, &cred, &token).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_skland_live_nav(state: State<'_, Arc<Mutex<AccountService>>>, user_id: String) -> Result<FeedLiveNav, String> {
    let (skland, cred, token) = creds!(state, user_id);
    FeedWebService::fetch_live_nav(&skland, &cred, &token).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_skland_bulletins(state: State<'_, Arc<Mutex<AccountService>>>, user_id: String, game_id: i32, cate_id: Option<i32>, subkind: Option<i32>) -> Result<Vec<FeedBulletin>, String> {
    let (skland, cred, token) = creds!(state, user_id);
    FeedWebService::fetch_bulletins(&skland, &cred, &token, game_id, cate_id.unwrap_or(0), subkind).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_skland_attitude_config(state: State<'_, Arc<Mutex<AccountService>>>, user_id: String) -> Result<Vec<FeedAttitudeConfig>, String> {
    let (skland, cred, token) = creds!(state, user_id);
    FeedWebService::fetch_attitude_config(&skland, &cred, &token).await.map_err(|e| e.to_string())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn get_skland_category_feed(state: State<'_, Arc<Mutex<AccountService>>>, user_id: String, game_id: i32, cate_id: i32, sort_type: Option<i32>, content_category_id: Option<i32>, page_token: Option<String>, page_size: Option<i32>, list_id: Option<String>) -> Result<FeedPage, String> {
    let (skland, cred, token) = creds!(state, user_id);
    FeedWebService::fetch_category_feed(&skland, &cred, &token, game_id, cate_id, sort_type.unwrap_or(4), content_category_id, page_token.as_deref().unwrap_or(""), page_size.unwrap_or(10), list_id.as_deref()).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_skland_web_recommend_feed(state: State<'_, Arc<Mutex<AccountService>>>, user_id: String, game_id: i32, page_token: Option<String>, page_size: Option<i32>, list_id: Option<String>) -> Result<FeedPage, String> {
    let (skland, cred, token) = creds!(state, user_id);
    FeedWebService::fetch_recommend_feed(&skland, &cred, &token, game_id, page_token.as_deref().unwrap_or(""), page_size.unwrap_or(10), list_id.as_deref()).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_skland_tag(state: State<'_, Arc<Mutex<AccountService>>>, user_id: String, tag_id: String) -> Result<FeedTagDetail, String> {
    let (skland, cred, token) = creds!(state, user_id);
    FeedWebService::fetch_tag(&skland, &cred, &token, &tag_id).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_skland_tag_feed(state: State<'_, Arc<Mutex<AccountService>>>, user_id: String, tag_id: String, sort_type: Option<i32>, page_token: Option<String>, page_size: Option<i32>, list_id: Option<String>) -> Result<FeedTagPage, String> {
    let (skland, cred, token) = creds!(state, user_id);
    FeedWebService::fetch_tag_feed(&skland, &cred, &token, &tag_id, sort_type.unwrap_or(1), page_token.as_deref().unwrap_or(""), page_size.unwrap_or(10), list_id.as_deref()).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn follow_skland_tag(state: State<'_, Arc<Mutex<AccountService>>>, user_id: String, tag_id: String, on: bool) -> Result<(), String> {
    let (skland, cred, token) = creds!(state, user_id);
    FeedWebService::set_tag_follow(&skland, &cred, &token, &tag_id, on).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_skland_hot_tags(state: State<'_, Arc<Mutex<AccountService>>>, user_id: String, game_id: Option<i32>) -> Result<Value, String> {
    let (skland, cred, token) = creds!(state, user_id);
    FeedWebService::fetch_hot_tags(&skland, &cred, &token, game_id.unwrap_or(0)).await.map_err(|e| e.to_string())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn get_skland_web_comments(state: State<'_, Arc<Mutex<AccountService>>>, user_id: String, parent_id: String, parent_kind: Option<String>, sort_type: Option<i32>, only_poster_id: Option<String>, page_token: Option<String>, page_size: Option<i32>, list_id: Option<String>) -> Result<FeedWebCommentPage, String> {
    let (skland, cred, token) = creds!(state, user_id);
    FeedWebService::fetch_web_comments(&skland, &cred, &token, &parent_id, parent_kind.as_deref().unwrap_or("item"), sort_type.unwrap_or(1), only_poster_id.as_deref(), page_token.as_deref().unwrap_or(""), page_size.unwrap_or(10), list_id.as_deref()).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn submit_skland_web_comment(state: State<'_, Arc<Mutex<AccountService>>>, user_id: String, draft: FeedCommentDraft) -> Result<Value, String> {
    let (skland, cred, token) = creds!(state, user_id);
    FeedWebService::submit_web_comment(&skland, &cred, &token, &draft).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn delete_skland_feed_comment(state: State<'_, Arc<Mutex<AccountService>>>, user_id: String, comment_id: String) -> Result<(), String> {
    let (skland, cred, token) = creds!(state, user_id);
    FeedWebService::delete_comment(&skland, &cred, &token, &comment_id).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn pin_skland_feed_comment(state: State<'_, Arc<Mutex<AccountService>>>, user_id: String, comment_id: String, pinned: bool) -> Result<(), String> {
    let (skland, cred, token) = creds!(state, user_id);
    FeedWebService::pin_comment(&skland, &cred, &token, &comment_id, pinned).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn set_skland_comment_like(state: State<'_, Arc<Mutex<AccountService>>>, user_id: String, comment_id: String, on: bool) -> Result<(), String> {
    let (skland, cred, token) = creds!(state, user_id);
    FeedWebService::set_comment_like(&skland, &cred, &token, &comment_id, on).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn set_skland_feed_attitude(state: State<'_, Arc<Mutex<AccountService>>>, user_id: String, item_id: String, attitude_id: String, on: bool) -> Result<(), String> {
    let (skland, cred, token) = creds!(state, user_id);
    FeedWebService::set_item_attitude(&skland, &cred, &token, &item_id, &attitude_id, on).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn block_skland_user(state: State<'_, Arc<Mutex<AccountService>>>, user_id: String, target_user_id: String, black: bool) -> Result<(), String> {
    let (skland, cred, token) = creds!(state, user_id);
    FeedWebService::set_user_block(&skland, &cred, &token, &target_user_id, black).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn delete_skland_feed_item(state: State<'_, Arc<Mutex<AccountService>>>, user_id: String, item_id: String) -> Result<(), String> {
    let (skland, cred, token) = creds!(state, user_id);
    FeedWebService::delete_item(&skland, &cred, &token, &item_id).await.map_err(|e| e.to_string())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn search_skland_web(state: State<'_, Arc<Mutex<AccountService>>>, user_id: String, tab: String, keyword: String, sort_type: Option<i32>, view_kind: Option<i32>, page_token: Option<String>, page_size: Option<i32>, list_id: Option<String>) -> Result<Value, String> {
    let (skland, cred, token) = creds!(state, user_id);
    FeedWebService::search_web(&skland, &cred, &token, &tab, &keyword, sort_type.unwrap_or(1), view_kind.unwrap_or(0), page_token.as_deref().unwrap_or(""), page_size.unwrap_or(10), list_id.as_deref()).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn search_skland_mention_users(state: State<'_, Arc<Mutex<AccountService>>>, user_id: String, keyword: String, page_token: Option<String>, page_size: Option<i32>) -> Result<Value, String> {
    let (skland, cred, token) = creds!(state, user_id);
    FeedWebService::search_mention_users(&skland, &cred, &token, &keyword, page_token.as_deref().unwrap_or(""), page_size.unwrap_or(10)).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_skland_user_collection(state: State<'_, Arc<Mutex<AccountService>>>, user_id: String, owner_id: String, page_token: Option<String>, page_size: Option<i32>, list_id: Option<String>) -> Result<FeedPage, String> {
    let (skland, cred, token) = creds!(state, user_id);
    FeedWebService::fetch_user_collection(&skland, &cred, &token, &owner_id, page_token.as_deref().unwrap_or(""), page_size.unwrap_or(10), list_id.as_deref()).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_skland_creation_items(state: State<'_, Arc<Mutex<AccountService>>>, user_id: String, audit_status: Option<i32>, view_kind: Option<i32>, page_number: Option<i32>, page_size: Option<i32>) -> Result<FeedPage, String> {
    let (skland, cred, token) = creds!(state, user_id);
    FeedWebService::fetch_creation_items(&skland, &cred, &token, audit_status.unwrap_or(2), view_kind, page_number.unwrap_or(1), page_size.unwrap_or(10)).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_skland_creation_counts(state: State<'_, Arc<Mutex<AccountService>>>, user_id: String, view_kind: Option<i32>) -> Result<Value, String> {
    let (skland, cred, token) = creds!(state, user_id);
    FeedWebService::creation_counts(&skland, &cred, &token, view_kind).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_skland_creation_detail(state: State<'_, Arc<Mutex<AccountService>>>, user_id: String, item_id: String) -> Result<Value, String> {
    let (skland, cred, token) = creds!(state, user_id);
    FeedWebService::get_creation_detail(&skland, &cred, &token, &item_id).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn upload_skland_image(state: State<'_, Arc<Mutex<AccountService>>>, user_id: String, data_url: String, file_name: String) -> Result<FeedUploadedImage, String> {
    let (skland, cred, token) = creds!(state, user_id);
    FeedWebService::upload_image(&skland, &cred, &token, &data_url, &file_name, None).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn save_skland_creation(state: State<'_, Arc<Mutex<AccountService>>>, user_id: String, draft: FeedDraftPayload, published: bool, item_id: Option<String>) -> Result<Value, String> {
    let (skland, cred, token) = creds!(state, user_id);
    FeedWebService::save_creation(&skland, &cred, &token, &draft, published, OptionalId(item_id.as_deref())).await.map_err(|e| e.to_string())
}
