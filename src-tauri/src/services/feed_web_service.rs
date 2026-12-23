//! 森空岛网页版 Feed 扩展：版区、话题、搜索分类、评论写操作与创作。
//! 请求形状依据官方网页端 bundle 与真实账号只读探测；写操作复用同一签名链路。
use serde_json::{json, Value};
use crate::models::feed::FeedPage;
use crate::models::feed_web::*;
use crate::services::skland_service::SklandService;
use crate::utils::AppError;
use crate::{log_debug, log_info};

pub const ACTION_LIKE_COMMENT: i64 = 11;
pub const ACTION_LIKE_ITEM: i64 = 12;
pub const ACTION_COLLECT_ITEM: i64 = 21;
pub const ACTION_COLLECT_VOLUME: i64 = 41;
pub const WEB_PAGE_SIZE_MAX: i32 = 20;

pub struct FeedWebService;

impl FeedWebService {
    async fn get(skland: &SklandService, cred: &str, token: &str, path: &str, query: &str) -> Result<Value, AppError> {
        skland.call_skland_api("GET", path, if query.is_empty() { None } else { Some(query) }, None, cred, token, vec![]).await
    }
    async fn post(skland: &SklandService, cred: &str, token: &str, path: &str, body: Value) -> Result<Value, AppError> {
        log_info!("FeedWebService::post {}", path);
        let json = skland.call_skland_api("POST", path, None, Some(body), cred, token, vec![]).await?;
        Ok(json)
    }
    async fn post_ok(skland: &SklandService, cred: &str, token: &str, path: &str, body: Value) -> Result<Value, AppError> {
        let json = Self::post(skland, cred, token, path, body).await?;
        Self::ensure_ok(&json, path)?;
        Ok(json.get("data").cloned().unwrap_or(Value::Null))
    }
    fn ensure_ok(json: &Value, endpoint: &str) -> Result<(), AppError> {
        let code = json.get("code").and_then(Value::as_i64).unwrap_or(-1);
        if code != 0 {
            let message = json.get("message").and_then(Value::as_str).unwrap_or("unknown error");
            return Err(AppError::ApiError { code: code as i32, message: format!("{} failed: {}", endpoint, message) });
        }
        Ok(())
    }
    fn parse<T: serde::de::DeserializeOwned>(json: &Value, name: &str) -> Result<T, AppError> {
        let data = json.get("data").ok_or_else(|| AppError::ApiError { code: -1, message: format!("{name}: response has no data") })?;
        serde_json::from_value(data.clone()).map_err(|e| AppError::ApiError { code: -1, message: format!("Failed to parse {name}: {e}") })
    }
    fn encode(value: &str) -> String { urlencoding::encode(value).into_owned() }
    fn nonempty<'a>(value: &'a str, field: &str) -> Result<&'a str, AppError> {
        let value = value.trim();
        if value.is_empty() { Err(AppError::ValidationError { message: format!("{field} must not be empty") }) } else { Ok(value) }
    }
    fn page_size(size: i32) -> i32 { size.clamp(1, WEB_PAGE_SIZE_MAX) }

    /// `/web/v2/home/index` 查询串：官方参数顺序，空游标不发送。
    fn category_query(
        game_id: i32,
        cate_id: i32,
        sort_type: i32,
        content_category_id: Option<i32>,
        page_token: &str,
        page_size: i32,
        list_id: &str,
    ) -> String {
        let mut query = format!(
            "pageSize={}&sortType={}&listId={}&gameId={}&cateId={}",
            Self::page_size(page_size),
            sort_type,
            list_id,
            game_id,
            cate_id
        );
        if let Some(content_id) = content_category_id.filter(|id| *id > 0) {
            query.push_str(&format!("&contentCategoryId={content_id}"));
        }
        if !page_token.is_empty() {
            query.push_str(&format!("&pageToken={}", Self::encode(page_token)));
        }
        query
    }

    /// `/web/v2/rec/index` 查询串：官方网页版版区「推荐」分区的参数（无 sortType / cateId）。
    fn recommend_query(game_id: i32, page_token: &str, page_size: i32, list_id: &str) -> String {
        let mut query = format!(
            "pageSize={}&listId={}&gameId={}",
            Self::page_size(page_size),
            list_id,
            game_id
        );
        if !page_token.is_empty() {
            query.push_str(&format!("&pageToken={}", Self::encode(page_token)));
        }
        query
    }

    pub async fn fetch_boards(skland: &SklandService, cred: &str, token: &str) -> Result<Vec<FeedWebGameEntry>, AppError> {
        let json = Self::get(skland, cred, token, "/web/v1/game", "").await?;
        let response: FeedBoardResponse = Self::parse(&json, "web game")?;
        Ok(response.list)
    }
    pub async fn fetch_live_nav(skland: &SklandService, cred: &str, token: &str) -> Result<FeedLiveNav, AppError> {
        let json = Self::get(skland, cred, token, "/web/v1/live/nav", "").await?;
        Self::parse(&json, "live/nav")
    }
    pub async fn fetch_bulletins(skland: &SklandService, cred: &str, token: &str, game_id: i32, cate_id: i32, subkind: Option<i32>) -> Result<Vec<FeedBulletin>, AppError> {
        // 无子筛选时与官方一致，只带 gameId / cateId（空参数不要发送）。
        let mut query = format!("gameId={}&cateId={}", game_id, cate_id);
        if let Some(sub) = subkind {
            query.push_str(&format!("&kind=0&subkind={sub}"));
        }
        let json = Self::get(skland, cred, token, "/web/v1/bulletins/list", &query).await?;
        let r: FeedBulletinResponse = Self::parse(&json, "bulletins/list")?;
        Ok(r.list)
    }
    pub async fn fetch_attitude_config(skland: &SklandService, cred: &str, token: &str) -> Result<Vec<FeedAttitudeConfig>, AppError> {
        let json = Self::get(skland, cred, token, "/web/v1/action/attitude/conf", "").await?;
        let r: FeedAttitudeConfigResponse = Self::parse(&json, "attitude config")?;
        Ok(r.attitudes)
    }

    pub async fn fetch_web_boards(skland: &SklandService, cred: &str, token: &str) -> Result<Vec<FeedWebGameEntry>, AppError> { Self::fetch_boards(skland, cred, token).await }

    /// 版区普通 / 官方分区流（`/web/v2/home/index`）。
    ///
    /// 官方 bundle：`sortType ||= cate.defaultSortType`；官方分区（kind=100）固定
    /// `sortType=2`（最新发布），内容分类筛选参数是 **`contentCategoryId`**（不是 `subkind`）。
    #[allow(clippy::too_many_arguments)]
    pub async fn fetch_category_feed(skland: &SklandService, cred: &str, token: &str, game_id: i32, cate_id: i32, sort_type: i32, content_category_id: Option<i32>, page_token: &str, page_size: i32, list_id: Option<&str>) -> Result<FeedPage, AppError> {
        let sort = match sort_type { 1 | 2 | 4 => sort_type, _ => 4 };
        let list = list_id.map(str::to_string).unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let query = Self::category_query(game_id, cate_id, sort, content_category_id, page_token, page_size, &list);
        log_debug!("FeedWebService::fetch_category_feed query={}", query);
        let json = Self::get(skland, cred, token, "/web/v2/home/index", &query).await?;
        let page = Self::parse(&json, "home/index")?;
        Ok(page)
    }

    /// 版区「推荐」分区流（`/web/v2/rec/index`），与官方网页版使用同一端点与参数。
    pub async fn fetch_recommend_feed(skland: &SklandService, cred: &str, token: &str, game_id: i32, page_token: &str, page_size: i32, list_id: Option<&str>) -> Result<FeedPage, AppError> {
        let list = list_id.map(str::to_string).unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let query = Self::recommend_query(game_id, page_token, page_size, &list);
        log_debug!("FeedWebService::fetch_recommend_feed query={}", query);
        let json = Self::get(skland, cred, token, "/web/v2/rec/index", &query).await?;
        let page = Self::parse(&json, "rec/index")?;
        Ok(page)
    }

    pub async fn fetch_tag(skland: &SklandService, cred: &str, token: &str, tag_id: &str) -> Result<FeedTagDetail, AppError> {
        let id = Self::nonempty(tag_id, "tag_id")?;
        let json = Self::get(skland, cred, token, "/web/v1/tag", &format!("id={}", Self::encode(id))).await?;
        let data = json.get("data").ok_or_else(|| AppError::ApiError { code: -1, message: "tag response has no data".into() })?;
        // 真连实测 data.tagAgg 直接展开；同时兼容门面包一层 tagAgg。
        let agg = data.get("tagAgg").unwrap_or(data);
        serde_json::from_value(agg.clone()).map_err(|e| AppError::ApiError { code: -1, message: format!("Failed to parse tag: {e}") })
    }
    #[allow(clippy::too_many_arguments)]
    pub async fn fetch_tag_feed(skland: &SklandService, cred: &str, token: &str, tag_id: &str, sort_type: i32, page_token: &str, page_size: i32, list_id: Option<&str>) -> Result<FeedTagPage, AppError> {
        let id = Self::nonempty(tag_id, "tag_id")?;
        let sort = match sort_type { 1 | 2 | 4 => sort_type, _ => 1 };
        let list = list_id.map(str::to_string).unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let query = format!("tagId={}&sortType={}&pageToken={}&pageSize={}&listId={}&gameId=0", Self::encode(id), sort, page_token, Self::page_size(page_size), list);
        let json = Self::get(skland, cred, token, "/web/v2/tag/index", &query).await?;
        Self::parse(&json, "tag/index")
    }
    pub async fn set_tag_follow(skland: &SklandService, cred: &str, token: &str, tag_id: &str, on: bool) -> Result<(), AppError> {
        let id = Self::nonempty(tag_id, "tag_id")?;
        Self::post_ok(skland, cred, token, "/web/v1/tag/relation", json!({"kind": if on {1} else {2}, "tagId": id})).await?;
        Ok(())
    }
    pub async fn fetch_hot_tags(skland: &SklandService, cred: &str, token: &str, game_id: i32) -> Result<Value, AppError> {
        let json = Self::get(skland, cred, token, "/web/v1/tag/hot/list", &format!("gameId={game_id}")).await?;
        Ok(json.get("data").cloned().unwrap_or(Value::Null))
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn fetch_web_comments(skland: &SklandService, cred: &str, token: &str, parent_id: &str, parent_kind: &str, sort_type: i32, only_poster_id: Option<&str>, page_token: &str, page_size: i32, list_id: Option<&str>) -> Result<FeedWebCommentPage, AppError> {
        let id = Self::nonempty(parent_id, "parent_id")?;
        let kind = if parent_kind == "comment" { "comment" } else { "item" };
        let sort = match sort_type { 1 | 2 | 3 => sort_type, _ => 1 };
        let list = list_id.filter(|v| !v.is_empty()).map(str::to_string).unwrap_or_else(|| uuid::Uuid::new_v4().simple().to_string()[..8].to_string());
        let mut query = format!("parentId={}&parentKind={}&sortType={}&pageToken={}&pageSize={}&listId={}", id, kind, sort, page_token, Self::page_size(page_size), list);
        if let Some(poster) = only_poster_id.filter(|s| !s.trim().is_empty()) { query.push_str(&format!("&userId={}", poster.trim())); }
        let json = Self::get(skland, cred, token, "/web/v1/comment/list-by-topic", &query).await?;
        let mut page: FeedWebCommentPage = Self::parse(&json, "comment/list-by-topic")?;
        // 官方前端只展示 status=1；兼容 meta 与 subMetas 的两种字段位置。
        let visible = |v: &Value| v.pointer("/comment/status").and_then(Value::as_i64).unwrap_or(1) == 1;
        page.list.retain(|e| visible(&e.meta));
        for entry in &mut page.list { entry.sub_metas.retain(visible); }
        Ok(page)
    }

    pub fn normalize_comment_draft(draft: &FeedCommentDraft) -> Result<Value, AppError> {
        let text = draft.text.as_str();
        let images: Vec<Value> = draft.images.iter().filter(|img| !img.id.trim().is_empty()).map(|img| json!(img)).collect();
        let has_format = draft.format.as_deref().is_some_and(|s| !s.trim().is_empty());
        if has_format {
            if text.chars().count() > 500 { return Err(AppError::ValidationError { message: "comment exceeds 500 characters".into() }); }
        } else {
            if text.trim().is_empty() && images.is_empty() && draft.emojis.is_empty() { return Err(AppError::ValidationError { message: "comment text or image is required".into() }); }
            if text.chars().count() + draft.emojis.len() > 500 { return Err(AppError::ValidationError { message: "comment exceeds 500 characters".into() }); }
        }
        let parent = draft.parent_id.trim();
        if parent.is_empty() { return Err(AppError::ValidationError { message: "parent_id must not be empty".into() }); }
        let level = match draft.level {
            1 | 2 => draft.level,
            _ => return Err(AppError::ValidationError { message: "comment level must be 1 or 2".into() }),
        };
        if draft.images.len() > 9 { return Err(AppError::ValidationError { message: "at most 9 images per comment".into() }); }
        for image in &draft.images {
            if image.id.trim().is_empty() || !image.url.starts_with("https://") {
                return Err(AppError::ValidationError { message: "comment image is invalid".into() });
            }
        }
        for emoji in &draft.emojis {
            if emoji.id.len() > 160 || !emoji.id.chars().all(|c| c.is_ascii_alphanumeric() || "_&-.+".contains(c)) {
                return Err(AppError::ValidationError { message: "invalid emoji id".into() });
            }
        }
        let (format, text_slice, at_slice, link_slice) = if let Some(raw) = draft.format.as_deref().filter(|s| !s.trim().is_empty()) {
            let parsed: Value = serde_json::from_str(raw).map_err(|e| AppError::ValidationError { message: format!("invalid comment format: {e}") })?;
            if parsed.get("version").and_then(Value::as_i64) != Some(1)
                || !parsed.get("data").is_some_and(Value::is_array)
            {
                return Err(AppError::ValidationError { message: "comment format must be version 1 with a data array".into() });
            }
            let has_inline = parsed.get("data").and_then(Value::as_array).is_some_and(|blocks| {
                blocks.iter().any(|block| block.get("contents").and_then(Value::as_array).is_some_and(|contents| !contents.is_empty()))
            });
            if !has_inline && images.is_empty() {
                return Err(AppError::ValidationError { message: "comment text or image is required".into() });
            }
            (raw.to_string(), draft.text_slice.clone(), draft.at_slice.clone(), draft.link_slice.clone())
        } else {
            let mut data = Vec::new();
            let mut slices = Vec::new();
            let mut next_id = 0usize;
            for line in text.split('\n') {
                let mut contents = Vec::new();
                if !line.is_empty() {
                    let id = next_id.to_string();
                    next_id += 1;
                    contents.push(json!({"type":"text","contentId":id}));
                    slices.push(json!({"id":id,"c":line}));
                }
                data.push(json!({"type":"paragraph","contents":contents}));
            }
            if !draft.emojis.is_empty() && data.is_empty() {
                data.push(json!({"type":"paragraph","contents":[]}));
            }
            for emoji in &draft.emojis {
                if data.is_empty() { data.push(json!({"type":"paragraph","contents":[]})); }
                let id = next_id.to_string();
                next_id += 1;
                let name = emoji.name.strip_prefix("skland_emoji__").unwrap_or(&emoji.name);
                data.last_mut().expect("paragraph added").as_object_mut()
                    .and_then(|paragraph| paragraph.get_mut("contents"))
                    .and_then(Value::as_array_mut)
                    .expect("paragraph contents are an array")
                    .push(json!({"type":"text","contentId":id}));
                slices.push(json!({"id":id,"c":format!("[\u{200b}{name}\u{200b}]")}));
            }
            (json!({"version":1,"data":data}).to_string(), slices, Vec::new(), Vec::new())
        };
        Ok(json!({"comment": {"parentId": parent, "level": level, "format": format, "textSlice": text_slice, "atSlice": at_slice, "linkSlice": link_slice, "imageListSlice": images}}))
    }

    pub async fn submit_web_comment(skland: &SklandService, cred: &str, token: &str, draft: &FeedCommentDraft) -> Result<Value, AppError> {
        let payload = Self::normalize_comment_draft(draft)?;
        let level = draft.level;
        log_info!("FeedWebService::submit_web_comment level={}", level);
        let json = Self::post(skland, cred, token, "/web/v1/comment/post", payload).await?;
        Self::ensure_ok(&json, "comment post")?;
        Ok(json)
    }
    pub async fn delete_comment(skland: &SklandService, cred: &str, token: &str, comment_id: &str) -> Result<(), AppError> {
        let id = Self::nonempty(comment_id, "comment_id")?;
        Self::post_ok(skland, cred, token, "/web/v1/comment/del", json!({"id": id})).await?; Ok(())
    }
    pub async fn pin_comment(skland: &SklandService, cred: &str, token: &str, comment_id: &str, pinned: bool) -> Result<(), AppError> {
        let id = Self::nonempty(comment_id, "comment_id")?;
        let path = if pinned { "/web/v1/comment/pin" } else { "/api/v1/comment/unpin" };
        Self::post_ok(skland, cred, token, path, json!({"id": id})).await?; Ok(())
    }
    pub async fn set_comment_like(skland: &SklandService, cred: &str, token: &str, comment_id: &str, on: bool) -> Result<(), AppError> {
        let id = Self::nonempty(comment_id, "comment_id")?;
        Self::set_action(skland, cred, token, if on { ACTION_LIKE_COMMENT } else { ACTION_LIKE_COMMENT }, id, on).await
    }
    pub async fn set_action(skland: &SklandService, cred: &str, token: &str, action: i64, object_id: &str, on: bool) -> Result<(), AppError> {
        if !matches!(action, ACTION_LIKE_COMMENT | ACTION_LIKE_ITEM | ACTION_COLLECT_ITEM | ACTION_COLLECT_VOLUME) { return Err(AppError::ValidationError { message: "unsupported action".into() }); }
        let id = Self::nonempty(object_id, "object_id")?;
        let path = if on { "/web/v1/action/trigger" } else { "/web/v1/action/cancel" };
        log_info!("FeedWebService action={} on={}", action, on);
        Self::post_ok(skland, cred, token, path, json!({"action": action, "objectId": id})).await?;
        Ok(())
    }
    /// 六种表态。默认点赞也走同一端点，仅在选中时附 attitudeId；取消始终 cancel-like。
    pub async fn set_item_attitude(skland: &SklandService, cred: &str, token: &str, item_id: &str, attitude_id: &str, on: bool) -> Result<(), AppError> {
        let id = Self::nonempty(item_id, "item_id")?;
        if on {
            let attitude = Self::nonempty(attitude_id, "attitude_id")?;
            let allowed = ["default", "kiss", "call", "agree", "cry", "shock"];
            if !allowed.contains(&attitude) { return Err(AppError::ValidationError { message: "unsupported attitude".into() }); }
            Self::post_ok(skland, cred, token, "/web/v1/action/item/like", json!({"itemId": id, "attitudeId": attitude})).await?;
        } else {
            Self::post_ok(skland, cred, token, "/web/v1/action/item/cancel-like", json!({"itemId": id})).await?;
        }
        Ok(())
    }

    /// 拉黑/移除黑名单（官方网页 relation/change kind=3/4）。与关注共用接口，但 kind 独立。
    pub async fn set_user_block(skland: &SklandService, cred: &str, token: &str, target_user_id: &str, black: bool) -> Result<(), AppError> {
        let id = Self::nonempty(target_user_id, "user_id")?;
        Self::post_ok(skland, cred, token, "/web/v1/relation/change", json!({"kind": if black {3} else {4}, "userId": id})).await?;
        Ok(())
    }

    pub async fn delete_item(skland: &SklandService, cred: &str, token: &str, item_id: &str) -> Result<(), AppError> {
        let id = Self::nonempty(item_id, "item_id")?;
        Self::post_ok(skland, cred, token, "/web/v1/item/del", json!({"id": id})).await?; Ok(())
    }
    #[allow(clippy::too_many_arguments)]
    pub async fn search_web(skland: &SklandService, cred: &str, token: &str, tab: &str, keyword: &str, sort_type: i32, view_kind: i32, page_token: &str, page_size: i32, list_id: Option<&str>) -> Result<Value, AppError> {
        let keyword = Self::nonempty(keyword, "keyword")?;
        let size = Self::page_size(page_size); // 网页搜索及攻略实测 10 稳定，所有分类统一夹到 10。
        let size = size.min(10);
        let list = list_id.filter(|v| !v.is_empty()).map(str::to_string).unwrap_or_else(|| uuid::Uuid::new_v4().simple().to_string()[..8].to_string());
        let encoded = Self::encode(keyword);
        let (path, query) = match tab {
            "user" => ("/web/v1/search/user", format!("keyword={}&pageSize={}&pageToken={}&listId={}", encoded, size, page_token, list)),
            "tag" => ("/web/v1/search/tag", format!("keyword={}&pageSize={}&pageToken={}&listId={}", encoded, size, page_token, list)),
            "guide" => ("/web/v2/search/walkthrough", format!("keyword={}&pageToken={}&pageSize={}&viewKind={}&sortType={}&listId={}", encoded, page_token, size, view_kind, if sort_type == 2 {2} else {1}, list)),
            _ => ("/web/v2/search/item", format!("keyword={}&pageToken={}&pageSize={}&viewKind={}&sortType={}&listId={}", encoded, page_token, size, view_kind, if sort_type == 2 {2} else {1}, list)),
        };
        let json = Self::get(skland, cred, token, path, &query).await?;
        Ok(json.get("data").cloned().unwrap_or(Value::Null))
    }

    /// @ 提及候选：官方 bundle `/web/v1/user/search`（`kind=1`）与空关键词时的
    /// `/web/v1/user/rec`（同样 `kind=1`）。关键词上限 15 字，超过直接回空列表。
    pub async fn search_mention_users(skland: &SklandService, cred: &str, token: &str, keyword: &str, page_token: &str, page_size: i32) -> Result<Value, AppError> {
        let keyword = keyword.trim();
        if keyword.chars().count() > 15 {
            return Ok(json!({"list": [], "pageToken": "", "hasMore": false}));
        }
        let size = Self::page_size(page_size).min(20);
        let (path, query) = if keyword.is_empty() {
            ("/web/v1/user/rec", format!("kind=1&pageToken={}&pageSize={}", page_token, size))
        } else {
            ("/web/v1/user/search", format!("keyword={}&kind=1&pageToken={}&pageSize={}", Self::encode(keyword), page_token, size))
        };
        let json = Self::get(skland, cred, token, path, &query).await?;
        Ok(json.get("data").cloned().unwrap_or(Value::Null))
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn fetch_user_collection(skland: &SklandService, cred: &str, token: &str, owner_id: &str, page_token: &str, page_size: i32, list_id: Option<&str>) -> Result<FeedPage, AppError> {
        let id = Self::nonempty(owner_id, "owner_id")?;
        let list = list_id.filter(|v| !v.is_empty()).map(str::to_string).unwrap_or_else(|| uuid::Uuid::new_v4().simple().to_string()[..8].to_string());
        let query = format!("pageSize={}&userId={}&pageToken={}&listId={}", Self::page_size(page_size).min(10), id, page_token, list);
        let json = Self::get(skland, cred, token, "/web/v2/action/collected-items", &query).await?;
        let mut page: FeedPage = Self::parse(&json, "collected-items")?;
        page.list.retain(|entry| !entry.item.id.is_empty());
        Ok(page)
    }

    pub async fn fetch_creation_items(skland: &SklandService, cred: &str, token: &str, audit_status: i32, view_kind: Option<i32>, page_number: i32, page_size: i32) -> Result<FeedPage, AppError> {
        let status = match audit_status { 0 | 1 | 2 | 3 | 4 | 100 => audit_status, _ => 2 };
        let page = page_number.max(1);
        let size = page_size.clamp(1, 20);
        let mut query = format!("auditStatus={}&pageNumber={}&pageSize={}&sortType=2", status, page, size);
        if let Some(kind) = view_kind.filter(|k| *k >= 0) { query.push_str(&format!("&viewKind={kind}")); }
        let json = Self::get(skland, cred, token, "/web/v2/creation/item/web-list", &query).await?;
        let data = json.get("data").cloned().unwrap_or(Value::Null);
        if let Ok(mut page) = serde_json::from_value::<FeedPage>(data.clone()) { return Ok(std::mem::take(&mut page)); }
        // 某些网页回包把条目包在 itemAgg / item 下。保留原始错误信息便于诊断。
        serde_json::from_value::<FeedPage>(data).map_err(|e| AppError::ApiError { code: -1, message: format!("Failed to parse creation list: {e}") })
    }

    pub async fn creation_counts(skland: &SklandService, cred: &str, token: &str, view_kind: Option<i32>) -> Result<Value, AppError> {
        let mut query = String::from("auditStatus=2&pageNumber=1&pageSize=0&sortType=2");
        if let Some(kind) = view_kind { query.push_str(&format!("&viewKind={kind}")); }
        let json = Self::get(skland, cred, token, "/web/v2/creation/item/web-list", &query).await?;
        Ok(json.pointer("/data/itemNumber").cloned().unwrap_or_else(|| json!({"pass":0,"pending":0,"reject":0,"trash":0})))
    }

    pub async fn get_creation_detail(skland: &SklandService, cred: &str, token: &str, item_id: &str) -> Result<Value, AppError> {
        let id = Self::nonempty(item_id, "item_id")?;
        let json = Self::get(skland, cred, token, "/web/v2/item", &format!("id={}", Self::encode(id))).await?;
        Ok(json.get("data").cloned().unwrap_or(Value::Null))
    }

    pub fn build_draft_payload(draft: &FeedDraftPayload, published: bool) -> Result<Value, AppError> {
        Self::build_draft_payload_with(draft, published).map(|body| body)
    }

    /// Real editor document conversion (paragraphs with logical IDs, text attributes).
    /// This mirrors the official Redocx output: a document OBJECT, not a comment format string.
    pub fn build_draft_payload_with(draft: &FeedDraftPayload, published: bool) -> Result<Value, AppError> {
        let title = draft.title.trim();
        let text = draft.text.as_str();
        if title.chars().count() > 100 { return Err(AppError::ValidationError { message: "title exceeds 100 characters".into() }); }
        if draft.game_id <= 0 || draft.cate_id <= 0 { return Err(AppError::ValidationError { message: "game and category are required".into() }); }
        if !matches!(draft.view_kind, 2 | 3) { return Err(AppError::ValidationError { message: "only text and image posts can be drafted here".into() }); }
        if published && title.is_empty() { return Err(AppError::ValidationError { message: "title must not be empty".into() }); }
        if published && text.trim().is_empty() && draft.images.is_empty() { return Err(AppError::ValidationError { message: "post body must not be empty".into() }); }
        if (draft.view_kind == 3 && text.chars().count() > 500) || (draft.view_kind == 2 && text.chars().count() > 20_000) {
            return Err(AppError::ValidationError { message: "post body exceeds the allowed length".into() });
        }
        if draft.view_kind == 2 && draft.images.is_empty() { return Err(AppError::ValidationError { message: "image posts require at least one uploaded image".into() }); }
        if draft.images.len() > 20 { return Err(AppError::ValidationError { message: "too many images".into() }); }
        let images: Vec<Value> = draft.images.iter().filter(|i| !i.id.trim().is_empty() && !i.url.trim().is_empty()).map(|i| json!({"id":i.id,"url":i.url,"width":i.width,"height":i.height,"size":i.size,"format":i.format})).collect();
        let cover = if draft.cover_image_id.trim().is_empty() { images.first().and_then(|i| i.get("id")).and_then(Value::as_str).unwrap_or("").to_string() } else { draft.cover_image_id.trim().to_string() };
        let parse_editor_document = |text: &str| -> Result<Value, AppError> {
            let doc_id: String = uuid::Uuid::new_v4().simple().to_string().chars().take(12).collect();
            let mut block_ids = Vec::new();
            let mut block_map = serde_json::Map::new();
            let mut push_paragraph = |contents: Vec<Value>, heading: Option<&str>, align: &str| {
                let block_id = uuid::Uuid::new_v4().simple().to_string().chars().take(12).collect::<String>();
                block_ids.push(json!(block_id.clone()));
                let text_kind = heading.unwrap_or("body");
                let value = json!({"id":block_id,"parentId":doc_id,"align":align,"kind":"text","text":{"kind":text_kind,"inlineElements":contents}});
                block_map.insert(block_id, value);
            };
            for line in text.split('\n') {
                let trimmed = line.trim_start();
                let (heading, content) = if let Some(line) = trimmed.strip_prefix("## ") { (Some("heading2"), line) } else if let Some(line) = trimmed.strip_prefix("# ") { (Some("heading1"), line) } else if let Some(line) = trimmed.strip_prefix("### ") { (Some("heading3"), line) } else { (None, line) };
                let mut parts = Vec::new(); let mut buffer = String::new();
                let flush = |buf: &mut String, parts: &mut Vec<Value>, bold: bool| {
                    if !buf.is_empty() {
                        let value = json!({
                            "kind":"text", "bold":bold, "italic":false, "strikeThrough":false,
                            "underline":false, "color":"", "text":{"text":buf.clone()}
                        });
                        parts.push(value);
                        buf.clear();
                    }
                };
                let mut chars = content.chars().peekable(); let mut bold = false;
                while let Some(ch) = chars.next() {
                    if ch == '*' {
                        if chars.peek() == Some(&'*') { chars.next(); flush(&mut buffer, &mut parts, bold); bold = !bold; continue; }
                    }
                    buffer.push(ch);
                }
                flush(&mut buffer, &mut parts, bold);
                if !parts.is_empty() || line.is_empty() { push_paragraph(parts, heading, "left"); }
            }
            Ok(json!({"id":doc_id,"version":"","blockIds":block_ids,"blockMap":block_map,"authorMap":{}}))
        };
        let document = parse_editor_document(text)?;
        let mut body = json!({
            "title": title, "gameId": draft.game_id, "cateId": draft.cate_id,
            "viewKind": draft.view_kind, "origin": draft.origin,
            "tagIds": draft.tag_ids, "imageList": images, "coverImageId": cover,
            "cover": {"id": cover}, "downloadEnable": draft.download_enable,
            "prePublishOn": draft.pre_publish_on, "publishedAtTs": draft.published_at_ts,
            "isAIGCStatementOn": draft.is_aigc_statement_on, "document": document,
        });
        if draft.content_category_id > 0 { body["contentCategoryId"] = json!(draft.content_category_id); }
        if !draft.volume_id.trim().is_empty() { body["volumeId"] = json!(draft.volume_id.trim()); }
        if !published { body["prePublishOn"] = json!(false); }
        Ok(body)
    }

    pub async fn save_creation(skland: &SklandService, cred: &str, token: &str, draft: &FeedDraftPayload, published: bool, existing_id: OptionalId<'_>) -> Result<Value, AppError> {
        let mut body = Self::build_draft_payload(draft, published)?;
        let path;
        if let Some(id) = existing_id.0 {
            path = "/web/v2/item/upd";
            body["id"] = json!(Self::nonempty(id, "item_id")?);
        } else { path = "/web/v2/item/sub"; }
        log_info!("FeedWebService::save_creation path={} published={}", path, published);
        let json = Self::post(skland, cred, token, path, body).await?;
        Self::ensure_ok(&json, path)?;
        Ok(json.get("data").cloned().unwrap_or_else(|| json!({})))
    }

    /// 上传一张图片：短时 STS 票据 + 表单直传对象存储，不把凭据带往 OSS。
    /// `data_url` 是 WebView FileReader 读取的 data URL；文件本体仅用于用户主动选择的图片。
    pub async fn upload_image(skland: &SklandService, cred: &str, token: &str, data_url: &str, file_name: &str, url_override: Option<&str>) -> Result<FeedUploadedImage, AppError> {
        let (meta, encoded) = data_url.split_once(',').ok_or_else(|| AppError::ValidationError { message: "invalid image data".into() })?;
        if !meta.starts_with("data:image/") || !meta.contains(";base64") { return Err(AppError::ValidationError { message: "only images are accepted".into() }); }
        use base64::Engine as _;
        let bytes = base64::engine::general_purpose::STANDARD.decode(encoded).map_err(|e| AppError::ValidationError { message: format!("invalid base64 image: {e}") })?;
        if bytes.is_empty() || bytes.len() > 15 * 1024 * 1024 { return Err(AppError::ValidationError { message: "image must be between 1 byte and 15MB".into() }); }
        let ext = file_name.rsplit_once('.').map(|(_, s)| s).filter(|s| !s.is_empty() && s.len() < 8 && s.chars().all(|c| c.is_ascii_alphanumeric())).unwrap_or("png").to_ascii_lowercase();
        let mime = match ext.as_str() { "jpg" | "jpeg" => "image/jpeg", "gif" => "image/gif", "webp" => "image/webp", "png" => "image/png", _ => return Err(AppError::ValidationError { message: "unsupported image format".into() }) };
        let ticket = if let Some(url) = url_override {
            // 仅允许用户已上传成功的公网图片用于评论/引用，不重新下载或上传。
            if !url.starts_with("https://") { return Err(AppError::ValidationError { message: "image URL must use https".into() }); }
            return Ok(FeedUploadedImage { id: uuid::Uuid::new_v4().simple().to_string(), url: url.to_string(), width: "0".into(), height: "0".into(), size: bytes.len().to_string(), format: ext });
        } else {
            let json = Self::post(skland, cred, token, "/web/v1/oss/sts", json!({"kind":"image", "fileExt": ext})).await?;
            Self::ensure_ok(&json, "oss/sts")?;
            let ticket: FeedUploadTicket = serde_json::from_value(json.get("data").cloned().unwrap_or(Value::Null)).map_err(|e| AppError::ApiError { code: -1, message: format!("Failed to parse upload ticket: {e}") })?;
            ticket
        };
        let upload_host = url::Url::parse(&ticket.upload_url).map_err(|e| AppError::ValidationError { message: e.to_string() })?.host_str().unwrap_or("").to_string();
        if !upload_host.ends_with(".aliyuncs.com") && upload_host != "bbs.hycdn.cn" { return Err(AppError::ValidationError { message: "unexpected image storage host".into() }); }
        let mut form = reqwest::multipart::Form::new();
        for (key, value) in &ticket.body { form = form.text(key.clone(), value.clone()); }
        let part = reqwest::multipart::Part::bytes(bytes.clone()).file_name(file_name.to_string()).mime_str(mime).map_err(|e| AppError::ValidationError { message: e.to_string() })?;
        form = form.part("file", part);
        let client = crate::utils::http_client::create_client();
        let method = if ticket.method.eq_ignore_ascii_case("PUT") { reqwest::Method::PUT } else { reqwest::Method::POST };
        let response = client.request(method, &ticket.upload_url).multipart(form).timeout(std::time::Duration::from_secs(60)).send().await.map_err(|e| AppError::NetworkError { message: crate::utils::http_client::describe_error(&e) })?;
        let status = response.status();
        let text = response.text().await.unwrap_or_default();
        if !status.is_success() { return Err(AppError::ApiError { code: status.as_u16() as i32, message: format!("image upload failed: {}", &text[..text.len().min(300)]) }); }
        if let Ok(v) = serde_json::from_str::<Value>(&text) { if let Some(code) = v.get("code").and_then(Value::as_i64) { if code != 0 { return Err(AppError::ApiError { code: code as i32, message: "image storage rejected upload".into() }); } } }
        let image_id = ticket.body.get("x:image_id").cloned().ok_or_else(|| AppError::ApiError { code: -1, message: "upload ticket has no image id".into() })?;
        Ok(FeedUploadedImage { id: image_id, url: ticket.address_url, width: "0".into(), height: "0".into(), size: bytes.len().to_string(), format: ext })
    }
}

/// 显式包装避免把「未提供 id」与空字符串混为一谈。
pub struct OptionalId<'a>(pub Option<&'a str>);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_plain_text_and_emoji_to_web_comment_slices() {
        let draft = FeedCommentDraft {
            parent_id: "item-42".into(),
            level: 1,
            text: "hello\nworld".into(),
            emojis: vec![FeedCommentEmoji { id: "skland_emoji__love".into(), name: "love".into() }],
            ..Default::default()
        };

        let payload = FeedWebService::normalize_comment_draft(&draft).unwrap();
        let comment = &payload["comment"];
        assert_eq!(comment["parentId"], "item-42");
        assert_eq!(comment["level"], 1);
        assert_eq!(comment["textSlice"][0]["c"], "hello");
        assert_eq!(comment["textSlice"][1]["c"], "world");
        assert_eq!(comment["textSlice"][2]["c"], "[\u{200b}love\u{200b}]");
        let format: Value = serde_json::from_str(comment["format"].as_str().unwrap()).unwrap();
        assert_eq!(format["version"], 1);
        assert_eq!(format["data"].as_array().unwrap().len(), 2);
        assert_eq!(format["data"][0]["contents"][0]["type"], "text");
        assert_eq!(comment["imageListSlice"].as_array().unwrap().len(), 0);
    }

    #[test]
    fn rejects_invalid_comment_levels_and_empty_comments() {
        let invalid_level = FeedCommentDraft { parent_id: "item-42".into(), level: 3, text: "hello".into(), ..Default::default() };
        assert!(FeedWebService::normalize_comment_draft(&invalid_level).is_err());
        let empty = FeedCommentDraft { parent_id: "item-42".into(), level: 1, ..Default::default() };
        assert!(FeedWebService::normalize_comment_draft(&empty).is_err());
    }

    #[test]
    fn accepts_format_only_comment_with_mentions_and_stickers() {
        let draft = FeedCommentDraft {
            parent_id: "item-42".into(),
            level: 1,
            text: "@alice hi".into(),
            format: Some(r#"{"version":1,"data":[{"type":"paragraph","contents":[{"type":"at","contentId":"0"},{"type":"text","contentId":"1"}]},{"type":"paragraph","contents":[{"type":"text","contentId":"2"}]},{"type":"paragraph","contents":[{"type":"emoji","id":"skland_emoji__Wupa_kiss"}]}]}"#.into()),
            text_slice: vec![json!({"id":"1","c":" hi"}), json!({"id":"2","c":"[\u{200b}比心\u{200b}]"})],
            at_slice: vec![json!({"id":"0","c":"alice","u":"uid-1"})],
            ..Default::default()
        };
        let payload = FeedWebService::normalize_comment_draft(&draft).unwrap();
        let comment = &payload["comment"];
        assert_eq!(comment["atSlice"][0]["u"], "uid-1");
        let format: Value = serde_json::from_str(comment["format"].as_str().unwrap()).unwrap();
        assert_eq!(format["data"][0]["contents"][0]["type"], "at");
        assert_eq!(format["data"][2]["contents"][0]["id"], "skland_emoji__Wupa_kiss");
        assert_eq!(comment["textSlice"][1]["c"], "[\u{200b}比心\u{200b}]");
    }

    #[test]
    fn builds_official_board_feed_queries() {
        let first = FeedWebService::category_query(1, 1, 2, Some(3), "", 10, "list-a");
        assert_eq!(first, "pageSize=10&sortType=2&listId=list-a&gameId=1&cateId=1&contentCategoryId=3");
        assert!(!first.contains("subkind"));
        assert!(!first.contains("pageToken"));

        let next = FeedWebService::category_query(1, 2, 4, None, "abc+=", 5, "list-a");
        assert!(next.contains("&pageToken=abc%2B%3D"));
        assert!(!next.contains("contentCategoryId"));

        let recommend = FeedWebService::recommend_query(1, "", 10, "list-r");
        assert_eq!(recommend, "pageSize=10&listId=list-r&gameId=1");
        assert!(!recommend.contains("sortType"));
        assert!(!recommend.contains("cateId"));
        assert_eq!(
            FeedWebService::recommend_query(3, "next", 10, "list-r"),
            "pageSize=10&listId=list-r&gameId=3&pageToken=next"
        );
    }

    #[test]
    fn builds_redocx_document_with_parented_blocks_and_preserved_whitespace() {
        let draft = FeedDraftPayload {
            title: "title".into(),
            game_id: 1,
            cate_id: 2,
            view_kind: 3,
            text: "  first\n## heading".into(),
            ..Default::default()
        };
        let payload = FeedWebService::build_draft_payload_with(&draft, true).unwrap();
        let document = &payload["document"];
        let block_ids = document["blockIds"].as_array().unwrap();
        assert_eq!(block_ids.len(), 2);
        assert_eq!(document["version"], "");
        assert!(document["authorMap"].is_object());
        let first = &document["blockMap"][block_ids[0].as_str().unwrap()];
        assert_eq!(first["parentId"], document["id"]);
        assert_eq!(first["text"]["inlineElements"][0]["text"]["text"], "  first");
        let heading = &document["blockMap"][block_ids[1].as_str().unwrap()];
        assert_eq!(heading["text"]["kind"], "heading2");
        assert_eq!(heading["text"]["inlineElements"][0]["text"]["text"], "heading");
    }
}
