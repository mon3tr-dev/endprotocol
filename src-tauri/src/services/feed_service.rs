//! 森空岛首页媒体推送（推荐流）服务
//!
//! 读：拉取推荐流、内容详情、评论列表。
//! 写：点赞 / 取消点赞、收藏 / 取消收藏、发表评论。
//!
//! # 端点来源
//!
//! 全部来自 Android 客户端抓包（`F:\catch`）反推，逐字段验证见
//! [`docs/feed_api.md`](../../../../docs/feed_api.md)。
//!
//! | 方法 | 端点 | 用途 |
//! |------|------|------|
//! | `GET` | `/api/v2/rec/index` | 推荐流（首页信息流） |
//! | `GET` | `/api/v2/item` | 内容详情 + 热门评论 |
//! | `GET` | `/api/v2/comment/list-by-item` | 评论列表 |
//! | `GET` | `/api/v1/game` | 游戏列表 + 首页 Tab |
//! | `POST` | `/api/v1/action/item/like` | **点赞 / 取消点赞** |
//! | `POST` | `/api/v1/action/trigger` | **收藏 / 取消收藏**（`action=21`） |
//! | `POST` | `/api/v2/comment/submit` | **发表评论** |
//!
//! # 写操作的语义
//!
//! `action/item/like` 与 `action/trigger` 都是**切换式**接口：
//! 同一个 body 再调一次就是取消。因此本地状态与服务端状态**必须**保持一致，
//! 否则会出现「点了显示已赞，实际服务端是未赞」的错位。调用方应使用服务端
//! 返回的计数（或重新拉一次详情）校正本地状态，不要凭空 +1/-1。
//!
//! 抓包里只录到**正向**操作（点赞、收藏、评论），取消方向是按「切换式」
//! 语义实现的 —— 详见 `docs/feed_api.md` §9。
//!
//! # 为什么不用 `reqwest` 直接拼 URL
//!
//! 签名算法（`sign`）的输入是 **query string 原文**（GET）或 **JSON body 原文**
//! （POST），必须与真正发出去的那一份逐字节一致。所以这里的每个查询串/请求体
//! 只构造一次，同时喂给 [`SklandService::call_skland_api`] 的 `query` / `body`
//! 参数 —— 由它内部统一做 `sign` 计算与 URL 拼接。

use serde_json::json;

use crate::models::feed::{
    FeedCommentPage, FeedGameEntry, FeedGameList, FeedItemDetail, FeedPage,
};
use crate::services::skland_service::SklandService;
use crate::utils::AppError;
use crate::{log_debug, log_info};

/// 首页推荐流默认每页条数（与官方客户端一致）。
pub const DEFAULT_PAGE_SIZE: i32 = 10;
/// 服务端接受的每页上限；超过会被服务端截断，这里提前夹住避免白跑。
pub const MAX_PAGE_SIZE: i32 = 20;

/// `POST /api/v1/action/trigger` 的 action 码：**收藏**（抓包 seq 294 实测）。
///
/// 其它码值（关注 / 转发 / 屏蔽）没有抓包样本，不要猜。
pub const ACTION_COLLECT: i64 = 21;

/// 允许的推荐流排序方式。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FeedSort {
    /// 推荐排序（`sortType=1`，抓包实测值）
    Recommend,
    /// 热门排序（`sortType=2`）—— **未在抓包中验证**，按官方客户端的取值约定实现。
    Hot,
}

impl FeedSort {
    fn as_query_value(self) -> i32 {
        match self {
            FeedSort::Recommend => 1,
            FeedSort::Hot => 2,
        }
    }

    /// 从字符串解析；未知值回退到推荐排序而不是报错（前端传错不该白屏）。
    pub fn parse(value: &str) -> Self {
        match value.trim().to_lowercase().as_str() {
            "hot" => FeedSort::Hot,
            _ => FeedSort::Recommend,
        }
    }
}

impl Default for FeedSort {
    fn default() -> Self {
        FeedSort::Recommend
    }
}

/// 推荐流请求参数
#[derive(Clone, Debug)]
pub struct FeedRequest {
    /// 0 = 全部游戏（首页「推荐」Tab）
    pub game_id: i32,
    /// 0 = 全部分区
    pub cate_id: i32,
    pub sort: FeedSort,
    /// 翻页游标；首页传空串
    pub page_token: String,
    pub page_size: i32,
    /// 一次「推荐会话」的随机 UUID。为空时由服务端自动生成。
    pub list_id: Option<String>,
}

impl Default for FeedRequest {
    fn default() -> Self {
        Self {
            game_id: 0,
            cate_id: 0,
            sort: FeedSort::default(),
            page_token: String::new(),
            page_size: DEFAULT_PAGE_SIZE,
            list_id: None,
        }
    }
}

impl FeedRequest {
    /// 生成翻页用的查询串。
    ///
    /// `list_id` 每次「新会话」（即下拉刷新）都应是新的 UUID，翻页沿用同一个。
    /// 这里把 `page_size` 夹到 `1..=MAX_PAGE_SIZE`，避免造出服务端不认的请求。
    fn to_query(&self) -> String {
        let page_size = self.page_size.clamp(1, MAX_PAGE_SIZE);
        let list_id = self
            .list_id
            .clone()
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        // 参数顺序固定：sign 的输入就是这串原文，改动顺序会让签名对不上。
        format!(
            "gameId={}&cateId={}&sortType={}&pageToken={}&pageSize={}&list_id={}",
            self.game_id,
            self.cate_id,
            self.sort.as_query_value(),
            self.page_token,
            page_size,
            list_id
        )
    }
}

/// 森空岛推荐流服务
pub struct FeedService;

impl FeedService {
    /// 拉取一页推荐流。
    ///
    /// - `page_token` 传空串表示首屏；后续把上一页的 `data.pageToken` 原样回传。
    /// - 服务端可能在 `pageSize` 之外多塞运营内容，`list.len()` 可能大于 `page_size`，
    ///   **不要**用 `list.len()` 判断是否还有下一页，只看 `hasMore`。
    pub async fn fetch_feed(
        skland: &SklandService,
        cred: &str,
        token: &str,
        request: FeedRequest,
    ) -> Result<FeedPage, AppError> {
        let query = request.to_query();
        log_debug!(
            "FeedService::fetch_feed: gameId={}, cateId={}, sort={:?}, pageToken={:?}",
            request.game_id,
            request.cate_id,
            request.sort,
            request.page_token
        );

        let json = skland
            .call_skland_api(
                "GET",
                "/api/v2/rec/index",
                Some(&query),
                None,
                cred,
                token,
                vec![],
            )
            .await?;

        let page = Self::parse_feed_response(&json)?;
        log_info!(
            "FeedService::fetch_feed: {} items, hasMore={}, pageToken={:?}",
            page.list.len(),
            page.has_more,
            page.page_token
        );
        Ok(page)
    }

    /// 解析 `GET /api/v2/rec/index` 的响应。
    ///
    /// 业务码非 0 时返回 `AppError::ApiError` 而不是静默空列表 —— 让前端能区分
    /// 「到底了」和「被风控/需要重新登录」。
    pub fn parse_feed_response(json: &serde_json::Value) -> Result<FeedPage, AppError> {
        let data = Self::extract_data(json, "rec/index")?;
        serde_json::from_value(data.clone()).map_err(|error| AppError::ApiError {
            code: -1,
            message: format!("Failed to parse feed page: {}", error),
        })
    }

    /// 拉取内容详情（含正文富文本与热门评论）。
    pub async fn fetch_item_detail(
        skland: &SklandService,
        cred: &str,
        token: &str,
        item_id: &str,
    ) -> Result<FeedItemDetail, AppError> {
        if item_id.trim().is_empty() {
            return Err(AppError::ValidationError {
                message: "item_id must not be empty".to_string(),
            });
        }

        let query = format!("id={}&teenager=0", item_id);
        let json = skland
            .call_skland_api(
                "GET",
                "/api/v2/item",
                Some(&query),
                None,
                cred,
                token,
                vec![],
            )
            .await?;

        let data = Self::extract_data(&json, "item")?;
        serde_json::from_value(data.clone()).map_err(|error| AppError::ApiError {
            code: -1,
            message: format!("Failed to parse item detail: {}", error),
        })
    }

    /// 拉取一页评论。
    ///
    /// `list_id` 是「这次进入详情页」的会话标识，**同一详情页内翻页要复用**；
    /// 为空时自动生成一个。
    pub async fn fetch_comments(
        skland: &SklandService,
        cred: &str,
        token: &str,
        item_id: &str,
        page_token: &str,
        page_size: i32,
        list_id: Option<&str>,
    ) -> Result<FeedCommentPage, AppError> {
        if item_id.trim().is_empty() {
            return Err(AppError::ValidationError {
                message: "item_id must not be empty".to_string(),
            });
        }

        let page_size = page_size.clamp(1, MAX_PAGE_SIZE);
        let list_id = list_id
            .map(str::to_string)
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        // sortType 固定 hot（抓包实测值）。
        let query = format!(
            "itemId={}&sortType=hot&pageToken={}&pageSize={}&listId={}",
            item_id, page_token, page_size, list_id
        );

        let json = skland
            .call_skland_api(
                "GET",
                "/api/v2/comment/list-by-item",
                Some(&query),
                None,
                cred,
                token,
                vec![],
            )
            .await?;

        let data = Self::extract_data(&json, "comment/list-by-item")?;
        serde_json::from_value(data.clone()).map_err(|error| AppError::ApiError {
            code: -1,
            message: format!("Failed to parse comment page: {}", error),
        })
    }

    /// 拉取游戏列表 + 首页 Tab（`关注 / 推荐 / 版区`）。
    pub async fn fetch_games(
        skland: &SklandService,
        cred: &str,
        token: &str,
    ) -> Result<Vec<FeedGameEntry>, AppError> {
        let json = skland
            .call_skland_api("GET", "/api/v1/game", None, None, cred, token, vec![])
            .await?;
        let data = Self::extract_data(&json, "game")?;
        let list: FeedGameList = serde_json::from_value(data.clone()).map_err(|error| {
            AppError::ApiError {
                code: -1,
                message: format!("Failed to parse game list: {}", error),
            }
        })?;
        Ok(list.list)
    }

    /// 统一「校验业务码 + 取出 data」。
    ///
    /// `call_skland_api` 对 `code == 0` 和少数幂等业务码都会返回 `Ok`，
    /// 这里必须再看一次 `code`，否则会把错误响应当成空数据。
    fn extract_data<'a>(
        json: &'a serde_json::Value,
        endpoint: &str,
    ) -> Result<&'a serde_json::Value, AppError> {
        let code = json.get("code").and_then(|c| c.as_i64()).unwrap_or(-1);
        if code != 0 {
            let message = json
                .get("message")
                .and_then(|m| m.as_str())
                .unwrap_or("unknown error");
            return Err(AppError::ApiError {
                code: code as i32,
                message: format!("{} failed: {}", endpoint, message),
            });
        }
        json.get("data").ok_or_else(|| AppError::ApiError {
            code: -1,
            message: format!("{}: response has no data field", endpoint),
        })
    }

    /// 同 [`Self::extract_data`]，但返回 owned 值（持有期需要跨语句使用时）。
    fn extract_data_owned(
        json: &serde_json::Value,
        endpoint: &str,
    ) -> Result<serde_json::Value, AppError> {
        Self::extract_data(json, endpoint).map(|data| data.clone())
    }

    /// 把 `itemRts` 里的字符串计数安全转成数字（前端展示用）。
    ///
    /// 服务端返回的是字符串（`"19248"`），直接给前端会让 `>` / 格式化运算都要先 parse，
    /// 不如在后端归一化。解析失败按 0 处理（宁可显示 0 也不整条报错）。
    pub fn parse_count(value: &str) -> i64 {
        value.trim().parse::<i64>().unwrap_or(0)
    }

    /// 互动计数汇总，便于前端一次性拿到「点赞/收藏/评论」三个数字。
    pub fn summarize_rts(rts: &crate::models::feed::FeedItemRts) -> serde_json::Value {
        json!({
            "liked": Self::parse_count(&rts.liked),
            "collected": Self::parse_count(&rts.collected),
            "commented": Self::parse_count(&rts.commented),
            "reposted": Self::parse_count(&rts.reposted),
        })
    }

    // ---------------------------------------------------------------
    // 写操作（点赞 / 收藏 / 评论）
    // ---------------------------------------------------------------

    /// 点赞 / 取消点赞。
    ///
    /// `POST /api/v1/action/item/like`，body `{"itemId":"<id>"}`（抓包 seq 292）。
    ///
    /// **切换式**：同一个 body 再调一次就是取消，所以这个函数**不需要**
    /// `liked` 参数 —— 服务端自己翻转。`FeedActionKind` 只用于日志/可读性，
    /// 不参与请求构造（真正会把「赞/取消赞」做成两个不同请求的是评论点赞，
    /// 那是别的端点）。
    ///
    /// 返回 `()`：响应体只有 `{"code":0,"message":"OK"}`，不含新计数。
    /// 调用方要更新界面，应把本地 `itemRel.like` 取反、`itemRts.liked` ±1，
    /// 或重新拉一次详情。
    pub async fn toggle_like(
        skland: &SklandService,
        cred: &str,
        token: &str,
        item_id: &str,
    ) -> Result<(), AppError> {
        let item_id = Self::require_id(item_id, "item_id")?;
        log_info!("FeedService::toggle_like: itemId={}", item_id);

        let body = json!({ "itemId": item_id });
        let json = skland
            .call_skland_api(
                "POST",
                "/api/v1/action/item/like",
                None,
                Some(body),
                cred,
                token,
                vec![],
            )
            .await?;
        Self::ensure_ok(&json, "action/item/like")
    }

    /// 收藏 / 取消收藏。
    ///
    /// `POST /api/v1/action/trigger`，body `{"action":21,"objectId":"<id>"}`
    /// （抓包 seq 294）。
    ///
    /// `action=21` 是抓包里实测到的**收藏**码值；同样是切换式。
    /// 其它 action 码（关注 / 转发 / 屏蔽）**未验证**，不在本函数范围内。
    pub async fn toggle_collect(
        skland: &SklandService,
        cred: &str,
        token: &str,
        item_id: &str,
    ) -> Result<(), AppError> {
        let item_id = Self::require_id(item_id, "item_id")?;
        log_info!("FeedService::toggle_collect: itemId={}", item_id);

        let body = json!({ "action": ACTION_COLLECT, "objectId": item_id });
        let json = skland
            .call_skland_api(
                "POST",
                "/api/v1/action/trigger",
                None,
                Some(body),
                cred,
                token,
                vec![],
            )
            .await?;
        Self::ensure_ok(&json, "action/trigger")
    }

    /// 发表评论（直接评论内容，不是回复别人的评论）。
    ///
    /// `POST /api/v2/comment/submit`（抓包 seq 318）。请求体的 `document` 是
    /// 类 Notion 块结构 —— 见 [`Self::comment_document`]。
    ///
    /// 返回新建的评论对象（含 `id` / `createdAtTs`），调用方可用它把新评论
    /// 直接插到列表顶部，不必整页重拉。
    pub async fn submit_comment(
        skland: &SklandService,
        cred: &str,
        token: &str,
        item_id: &str,
        text: &str,
    ) -> Result<crate::models::feed::FeedComment, AppError> {
        let item_id = Self::require_id(item_id, "item_id")?;
        let text = text.trim();
        if text.is_empty() {
            return Err(AppError::ValidationError {
                message: "comment text must not be empty".to_string(),
            });
        }
        log_info!(
            "FeedService::submit_comment: itemId={}, len={}",
            item_id,
            text.chars().count()
        );

        let body = json!({
            // 抓包实测值：直接评论内容用 "item"
            "replyToObjectKind": "item",
            "replyToObjectId": item_id,
            "document": Self::comment_document(text),
            "images": [],
        });

        let json = skland
            .call_skland_api(
                "POST",
                "/api/v2/comment/submit",
                None,
                Some(body),
                cred,
                token,
                vec![],
            )
            .await?;

        let data = Self::extract_data_owned(&json, "comment/submit")?;
        let comment = data
            .get("comment")
            .ok_or_else(|| AppError::ApiError {
                code: -1,
                message: "comment/submit: response has no data.comment".to_string(),
            })?;
        serde_json::from_value(comment.clone()).map_err(|error| AppError::ApiError {
            code: -1,
            message: format!("Failed to parse submitted comment: {}", error),
        })
    }

    /// 构造评论正文的富文本块。
    ///
    /// 结构与抓包 seq 318 完全一致：一个 `text` 块，内含一个 `text` 行内元素。
    /// 块 id 用随机串（服务端接受客户端生成的 id；客户端自己的实现也是随机的）。
    ///
    /// 只支持**纯文本**：加粗/斜体/表情/@提及 需要更复杂的 inlineElements，
    /// 抓包里没有对应样本，未实现（见 `docs/feed_api.md` §9）。
    pub fn comment_document(text: &str) -> serde_json::Value {
        let doc_id = uuid::Uuid::new_v4().simple().to_string();
        let block_id = format!("u_{}", uuid::Uuid::new_v4().simple());

        json!({
            "id": doc_id,
            "blockIds": [block_id],
            "blockMap": {
                &block_id: {
                    "id": &block_id,
                    "parentId": doc_id,
                    "align": "left",
                    "kind": "text",
                    "text": {
                        "inlineElements": [{
                            "bold": false,
                            "italic": false,
                            "strikeThrough": false,
                            "underline": false,
                            "color": "",
                            "kind": "text",
                            "text": { "text": text },
                        }],
                        "kind": "body",
                    },
                }
            },
            "authorMap": {},
            "version": "",
        })
    }

    /// 校验 id 非空（空 id 发出去只会拿到无意义的服务端错误）。
    fn require_id<'a>(value: &'a str, field: &str) -> Result<&'a str, AppError> {
        let trimmed = value.trim();
        if trimmed.is_empty() {
            return Err(AppError::ValidationError {
                message: format!("{} must not be empty", field),
            });
        }
        Ok(trimmed)
    }

    /// 写操作只要 `code == 0`，响应体没有可用的 data。
    fn ensure_ok(json: &serde_json::Value, endpoint: &str) -> Result<(), AppError> {
        let code = json.get("code").and_then(|c| c.as_i64()).unwrap_or(-1);
        if code != 0 {
            let message = json
                .get("message")
                .and_then(|m| m.as_str())
                .unwrap_or("unknown error");
            return Err(AppError::ApiError {
                code: code as i32,
                message: format!("{} failed: {}", endpoint, message),
            });
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 签名依赖 query 原文：参数顺序必须稳定，否则线上签名会突然全挂。
    #[test]
    fn query_string_has_stable_parameter_order() {
        let req = FeedRequest {
            game_id: 0,
            cate_id: 0,
            sort: FeedSort::Recommend,
            page_token: String::new(),
            page_size: 10,
            list_id: Some("11111111-2222-3333-4444-555555555555".to_string()),
        };
        assert_eq!(
            req.to_query(),
            "gameId=0&cateId=0&sortType=1&pageToken=&pageSize=10&list_id=11111111-2222-3333-4444-555555555555"
        );
    }

    /// 抓包首屏 `pageToken` 是**空串而不是省略**，这里钉住这个细节。
    #[test]
    fn first_page_token_is_empty_string_not_omitted() {
        let req = FeedRequest::default();
        let q = req.to_query();
        assert!(q.contains("&pageToken=&"), "首屏 pageToken 必须是空串: {}", q);
    }

    /// 翻页把上一页的 pageToken 原样带回。
    #[test]
    fn page_token_is_passed_through_verbatim() {
        let req = FeedRequest {
            page_token: "2".to_string(),
            list_id: Some("abc".to_string()),
            ..Default::default()
        };
        assert!(req.to_query().contains("pageToken=2"));
    }

    /// 超出上限的 pageSize 要被夹住，而不是原样发出去。
    #[test]
    fn page_size_is_clamped() {
        let req = FeedRequest {
            page_size: 999,
            list_id: Some("x".to_string()),
            ..Default::default()
        };
        assert!(req.to_query().contains("pageSize=20"));
    }

    /// 未知排序值回退推荐，不 panic。
    #[test]
    fn unknown_sort_falls_back_to_recommend() {
        assert_eq!(FeedSort::parse("hot"), FeedSort::Hot);
        assert_eq!(FeedSort::parse("HOT"), FeedSort::Hot);
        assert_eq!(FeedSort::parse("nonsense"), FeedSort::Recommend);
    }

    /// 业务码非 0 必须报错，不能退化成空列表（否则前端会把风控当成「到底了」）。
    #[test]
    fn non_zero_code_surfaces_as_error() {
        let json = json!({"code": 10000, "message": "请求异常"});
        let err = FeedService::parse_feed_response(&json).unwrap_err();
        match err {
            AppError::ApiError { code, message } => {
                assert_eq!(code, 10000);
                assert!(message.contains("请求异常"), "message={}", message);
            }
            other => panic!("expected ApiError, got {:?}", other),
        }
    }

    /// 用真实抓包裁剪出来的 rec/index 响应验证解析链路。
    #[test]
    fn parses_real_rec_index_response() {
        let raw = json!({
            "code": 0,
            "message": "OK",
            "timestamp": "1796489319",
            "data": {
                "list": [{
                    "item": {"id": "6539889", "userId": "375344", "gameId": 1, "cateId": 32,
                             "viewKind": 2, "title": "包臀裙好显小肚子",
                             "createdAtTs": "1796378027", "imageList": [], "videoList": []},
                    "user": {"id": "375344", "nickname": "粉粉"},
                    "itemRel": {"like": false, "collect": false},
                    "itemRts": {"liked": "19248", "collected": "665", "commented": "131"},
                    "tags": []
                }],
                "pageToken": "2",
                "pageSize": 10,
                "hasMore": true,
                "track": {"requestId": "10.6a2196f267821b411fd96b7ca424a644"}
            }
        });

        let page = FeedService::parse_feed_response(&raw).expect("parse");
        assert_eq!(page.list.len(), 1);
        assert_eq!(page.page_token, "2");
        assert!(page.has_more);
        assert_eq!(
            page.track.as_ref().map(|t| t.request_id.as_str()),
            Some("10.6a2196f267821b411fd96b7ca424a644"),
            "track.requestId 是埋点关联 ID，必须保留"
        );
        assert_eq!(page.list[0].item_rts.liked, "19248");
    }

    /// 计数归一化：字符串 → 数字，非法值按 0。
    #[test]
    fn counts_are_normalized() {
        assert_eq!(FeedService::parse_count("19248"), 19248);
        assert_eq!(FeedService::parse_count("0"), 0);
        assert_eq!(FeedService::parse_count(""), 0);
        assert_eq!(FeedService::parse_count("abc"), 0);
    }

    /// 真实抓包里的 itemRts 汇总。
    #[test]
    fn summarizes_interaction_counts() {
        let rts: crate::models::feed::FeedItemRts = serde_json::from_value(json!({
            "liked": "19248", "collected": "665", "reposted": "0", "commented": "131",
            "attitudes": [{"id": "default", "count": "19232", "weight": 6}]
        }))
        .expect("parse rts");

        let summary = FeedService::summarize_rts(&rts);
        assert_eq!(summary["liked"], 19248);
        assert_eq!(summary["collected"], 665);
        assert_eq!(summary["commented"], 131);
    }

    // ---------------------------------------------------------------
    // 写操作（只验证请求构造，不发网络）
    // ---------------------------------------------------------------

    /// 评论体必须与抓包 seq 318 的结构**逐字段同构**。
    ///
    /// 服务端对这个结构是严格的（`document` 少一层都会 400），
    /// 所以这里把形状钉死，而不是只断言「非空」。
    #[test]
    fn comment_document_matches_capture_shape() {
        let doc = FeedService::comment_document("这下看懂了");

        // 顶层字段
        assert!(doc["id"].as_str().is_some_and(|s| !s.is_empty()));
        assert_eq!(doc["authorMap"], json!({}));
        assert_eq!(doc["version"], json!(""));

        // blockIds 与 blockMap 必须一一对应（key 就是 blockIds 里的元素）
        let block_ids = doc["blockIds"].as_array().expect("blockIds");
        assert_eq!(block_ids.len(), 1);
        let block_id = block_ids[0].as_str().expect("block id");
        let block = &doc["blockMap"][block_id];
        assert!(!block.is_null(), "blockMap 里缺少 blockIds 指向的块");

        // 块字段
        assert_eq!(block["id"], json!(block_id));
        assert_eq!(block["parentId"], doc["id"]);
        assert_eq!(block["align"], json!("left"));
        assert_eq!(block["kind"], json!("text"));
        assert_eq!(block["text"]["kind"], json!("body"));

        // 行内元素：4 个布尔全 false + color 空串 + kind text
        let inline = block["text"]["inlineElements"]
            .as_array()
            .expect("inlineElements");
        assert_eq!(inline.len(), 1);
        assert_eq!(inline[0]["bold"], json!(false));
        assert_eq!(inline[0]["italic"], json!(false));
        assert_eq!(inline[0]["strikeThrough"], json!(false));
        assert_eq!(inline[0]["underline"], json!(false));
        assert_eq!(inline[0]["color"], json!(""));
        assert_eq!(inline[0]["kind"], json!("text"));
        assert_eq!(inline[0]["text"]["text"], json!("这下看懂了"));
    }

    /// 两次构造的文档 id / 块 id 必须不同（否则同一会话里发多条评论会撞 id）。
    #[test]
    fn comment_document_ids_are_unique_per_call() {
        let a = FeedService::comment_document("a");
        let b = FeedService::comment_document("b");
        assert_ne!(a["id"], b["id"], "document id 不应重复");
        assert_ne!(a["blockIds"][0], b["blockIds"][0], "block id 不应重复");
    }

    /// 收藏码值必须是抓包实测的 21。
    #[test]
    fn collect_action_code_is_21() {
        assert_eq!(ACTION_COLLECT, 21);
    }

    /// 空 id / 空文本必须在**发请求之前**就被拦下。
    #[test]
    fn empty_inputs_are_rejected_before_network() {
        assert!(FeedService::require_id("   ", "item_id").is_err());
        assert!(FeedService::require_id("", "item_id").is_err());
        assert_eq!(FeedService::require_id(" 123 ", "item_id").unwrap(), "123");
    }

    /// 写操作的业务码校验：非 0 必须报错。
    #[test]
    fn write_response_non_zero_code_is_error() {
        assert!(FeedService::ensure_ok(&json!({"code": 0, "message": "OK"}), "x").is_ok());

        let err = FeedService::ensure_ok(&json!({"code": 10000, "message": "请求异常"}), "x")
            .unwrap_err();
        match err {
            AppError::ApiError { code, message } => {
                assert_eq!(code, 10000);
                assert!(message.contains("请求异常"));
            }
            other => panic!("expected ApiError, got {:?}", other),
        }
    }
}
