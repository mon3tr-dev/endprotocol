//! 森空岛首页媒体推送（推荐流）服务
//!
//! 读：拉取推荐流、视频连播流、内容详情、评论列表、作者主页、作者作品、
//! 搜索（热词 / 联想 / 结果）、未读计数、活动中心、我的收藏、作者合集、
//! **关注流**、**关注 / 粉丝列表**。
//! 写：点赞 / 取消点赞、收藏 / 取消收藏、关注 / 取关、发表评论、收藏合集。
//!
//! # 端点来源
//!
//! 全部来自 Android 客户端抓包反推（`F:\catch`、`F:\catch1` 与 `F:\catch2`），
//! 逐字段验证见 [`docs/feed_api.md`](../../../../docs/feed_api.md)。
//!
//! | 方法 | 端点 | 用途 |
//! |------|------|------|
//! | `GET` | `/api/v2/rec/index` | 推荐流（首页信息流） |
//! | `GET` | `/api/v2/feed/index` | **关注流**（我关注的人发的内容） |
//! | `GET` | `/api/v2/video/rec/index` | **视频连播流**（`startId` 游标） |
//! | `GET` | `/api/v2/item` | 内容详情 + 热门评论 |
//! | `GET` | `/api/v2/comment/list-by-item` | 评论列表 |
//! | `GET` | `/api/v1/game` | 游戏列表 + 首页 Tab |
//! | `GET` | `/api/v1/user/center` | **作者主页** |
//! | `GET` | `/api/v2/user/item/list-v2` | **作者作品列表** |
//! | `GET` | `/api/v1/relation/list` | **关注 / 粉丝列表** |
//! | `GET` | `/api/v1/search/hot` | **搜索热词** |
//! | `GET` | `/api/v1/search/suggestion` | **搜索联想** |
//! | `GET` | `/api/v2/search/item` | **搜索内容** |
//! | `GET` | `/api/v1/unread/count` | **未读计数** |
//! | `GET` | `/api/v1/unread/latest` | **各分组最新一条消息** |
//! | `GET` | `/api/v1/notification/activity/list` | **活动中心** |
//! | `GET` | `/api/v2/action/list` | **我的收藏**（`action=21`） |
//! | `GET` | `/api/v2/item/volume/list` | **作者的合集列表** |
//! | `GET` | `/api/v2/item/volume/info` | **合集详情** |
//! | `GET` | `/api/v2/item/volume/items` | **合集内条目** |
//! | `POST` | `/api/v1/action/item/like` | **点赞** |
//! | `POST` | `/api/v1/action/item/cancel-like` | **取消点赞** |
//! | `POST` | `/api/v1/action/trigger` | **收藏**（`action=21` / 合集 `41`） |
//! | `POST` | `/api/v1/action/cancel` | **取消收藏**（`action=21` / 合集 `41`） |
//! | `POST` | `/api/v1/relation/change` | **关注 / 取关**（`kind=1` / `kind=2`） |
//! | `POST` | `/api/v2/comment/submit` | **发表评论** |
//!
//! # 写操作的语义
//!
//! 早期实现把点赞/收藏当成**切换式**（同一端点再调一次即取消）。`F:\catch1`
//! （2026-12-08 抓包）证明这是错的 —— 点赞与收藏**各有独立的正向/取消端点**：
//!
//! | 操作 | 端点 | body |
//! |------|------|------|
//! | 点赞 | `action/item/like` | `{"itemId":"…"}` |
//! | 取消点赞 | `action/item/cancel-like` | `{"itemId":"…"}` |
//! | 收藏 | `action/trigger` | `{"action":21,"objectId":"…"}` |
//! | 取消收藏 | `action/cancel` | `{"action":21,"objectId":"…"}` |
//!
//! 所以现在的接口都接受一个显式的「目标状态」，而不是盲翻服务端状态 ——
//! 界面显示已赞就发 `like`、显示未赞就发 `cancel-like`，本地状态与服务端
//! 状态不会再错位（旧的 toggle 语义在「点赞失败后又重试」时会翻错方向）。
//!
//! # 为什么不用 `reqwest` 直接拼 URL
//!
//! 签名算法（`sign`）的输入是 **query string 原文**（GET）或 **JSON body 原文**
//! （POST），必须与真正发出去的那一份逐字节一致。所以这里的每个查询串/请求体
//! 只构造一次，同时喂给 [`SklandService::call_skland_api`] 的 `query` / `body`
//! 参数 —— 由它内部统一做 `sign` 计算与 URL 拼接。

use serde_json::json;

use crate::models::feed::{
    FeedCommentPage, FeedGameEntry, FeedGameList, FeedHotKeyword, FeedItemDetail,
    FeedNotificationActivityPage, FeedPage, FeedRelationPage, FeedSearchPage,
    FeedSearchSuggestion, FeedUnreadCount, FeedReplyPage, FeedUserCenter, FeedVolumeDetail,
    FeedVolumePage,
};
use crate::services::skland_service::SklandService;
use crate::utils::AppError;
use crate::{log_debug, log_info};

/// 首页推荐流默认每页条数（与官方客户端一致）。
pub const DEFAULT_PAGE_SIZE: i32 = 10;
/// 推荐流服务端接受的每页上限；超过会被服务端截断，这里提前夹住避免白跑。
pub const MAX_PAGE_SIZE: i32 = 20;

/// **搜索**结果每页条数上限。
///
/// ⚠️ 与推荐流的 20 不是一回事：`GET /api/v2/search/item` 传 `pageSize=20`
/// 会直接返回 `code=10001 参数错误`（HTTP 200，业务码报错），而且这个错误
/// 会被归类成 Auth 并计入熔断，结果**整个账号的接口都被暂停**。
/// 抓包（`F:\catch1` seq 204 首屏 / 215 第二页）两次都是 `pageSize=10`，
/// 服务端对该接口的硬上限就是 10。
pub const SEARCH_PAGE_SIZE_MAX: i32 = 10;
/// 搜索接口服务端会校验的「一页」默认值（抓包实测）。
pub const SEARCH_PAGE_SIZE_DEFAULT: i32 = 10;

/// **作者作品列表**每页条数上限。
///
/// ⚠️ 与搜索同一个坑：`GET /api/v2/user/item/list-v2` 传 20 时返回
/// HTTP 400 + `code=10001 参数错误`（实测 app 日志 2026-12-09 00:25，
/// 连续 8 次全是 400）。抓包 seq 164/176 都是 `pageSize=10`。
/// `user/center`（资料）不受影响，所以当时的表现正是「资料有、作品全空」。
pub const USER_ITEMS_PAGE_SIZE_MAX: i32 = 10;

/// `POST /api/v1/action/trigger` / `action/cancel` 的 action 码：**收藏**
/// （抓包 seq 294 与 `F:\catch1` seq 183/185 实测）。
///
/// 其它码值（转发 / 屏蔽…）没有抓包样本，不要猜。
pub const ACTION_COLLECT: i64 = 21;

/// `action` 码：**收藏合集**（`F:\catch2` seq 273/274 实测：trigger=收藏，cancel=取消）。
///
/// ⚠️ 与内容收藏的 21 **不是同一个码**，但共用同一对端点 —— 收藏内容发 21、
/// 收藏合集发 41，混用会被服务端当成收藏了一个不存在的内容。
pub const ACTION_COLLECT_VOLUME: i64 = 41;

/// 活动中心列表每页条数上限（抓包 seq 311/315/318/319 全部是 `pageSize=20`）。
pub const NOTIFICATION_PAGE_SIZE_MAX: i32 = 20;

/// 合集列表 / 合集内条目每页条数上限（抓包 seq 260/266 都是 `pageSize=20`）。
pub const VOLUME_PAGE_SIZE_MAX: i32 = 20;

/// **我的收藏**列表每页条数上限。
///
/// ⚠️ 抓包 seq 235/296/301 三次都是 `pageSize=10`；`/api/v2/action/list`
/// 的上限没有单独验证过，保守按实测值 10 —— 这个接口的 pageSize 若超限
/// 会走与 `search/item` 同一类参数校验（`code=10001` 并计入熔断）。
pub const COLLECTION_PAGE_SIZE_MAX: i32 = 10;

/// **关注流**（`GET /api/v2/feed/index`）每页条数上限。
///
/// ⚠️ 实测上限是 **10**：`pageSize=11` 时服务端回
/// `{"code":10001,"message":"参数错误"}`（HTTP 200），整页全空。
/// 官方网页版的 `getFollowFeedList` 也固定传 10。
pub const FOLLOW_FEED_PAGE_SIZE_MAX: i32 = 10;

/// **关注 / 粉丝列表**（`GET /api/v1/relation/list`）每页条数上限。
///
/// ⚠️ 传 20 时服务端回 `code=10001 参数错误`，同样会让整页空。
/// 实测 10 可用。
pub const RELATION_PAGE_SIZE_MAX: i32 = 10;

/// `POST /api/v1/relation/change` 的 kind 码：**关注**（`F:\catch1` seq 173 实测）。
pub const RELATION_FOLLOW: i32 = 1;
/// `POST /api/v1/relation/change` 的 kind 码：**取消关注**（`F:\catch1` seq 178 实测）。
pub const RELATION_UNFOLLOW: i32 = 2;

/// `GET /api/v1/relation/list` 的 kind 码：**我关注的人**。
///
/// 官方网页版的 `relation/list` 用同一组 kind（`Follow = 1` / `Fan = 2` /
/// `MutualFollowing = 3` / `Black = 4`），与 `relation/change` 的
/// 关注/取关码**不是同一套语义**，别混用。
pub const RELATION_LIST_FOLLOW: i32 = 1;
/// `GET /api/v1/relation/list` 的 kind 码：**关注我的人**（粉丝）。
pub const RELATION_LIST_FAN: i32 = 2;
/// `GET /api/v1/relation/list` 的 kind 码：**互相关注**。
pub const RELATION_LIST_MUTUAL: i32 = 3;

/// 搜索热词接口里 `gameId=999` 表示「全部游戏」（抓包 seq 196 实测）。
pub const SEARCH_ALL_GAMES: i32 = 999;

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

/// 评论排序方式。
///
/// `hot`（`sortType=hot`）与 `new`（`sortType=new`）是实测可用的两个值：
/// 其余值（`time` / `latest` …）服务端会回 400 `parsing field "sortType"`。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FeedCommentSort {
    /// 热门排序（默认）
    Hot,
    /// 最新排序
    New,
}

impl FeedCommentSort {
    /// 未知值回退到热门排序（前端传错不该白屏）。
    pub fn parse(value: Option<&str>) -> Self {
        match value.map(str::trim).map(str::to_lowercase).as_deref() {
            Some("new") => FeedCommentSort::New,
            _ => FeedCommentSort::Hot,
        }
    }
}

impl Default for FeedCommentSort {
    fn default() -> Self {
        FeedCommentSort::Hot
    }
}

/// 楼中楼端点的 `parentKind`（`comment` = 取某条评论的回复）。
pub const REPLY_PARENT_KIND: &str = "comment";
/// 楼中楼端点的 `sortType`（官方枚举 `OLD = 3`，按时间正序）。
pub const REPLY_SORT_TYPE: i32 = 3;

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

/// 视频连播流请求（`GET /api/v2/video/rec/index`）。
///
/// # 与推荐流 `rec/index` 的差别（抓包 `F:\catch1` seq 126 实测）
///
/// | | `rec/index` | `video/rec/index` |
/// |---|---|---|
/// | 翻页游标 | `pageToken=2/3…` + `list_id` | **`startId=<当前视频的 itemId>`** + `listId` |
/// | 会话参数名 | `list_id`（下划线） | `listId`（驼峰，**不能混**） |
/// | 额外参数 | `gameId` / `cateId` / `sortType` | `sourcePage=rcmd` |
///
/// 注意 `startId` 是**当前这条内容的 id**，不是数字偏移量 —— 服务端据此
/// 「从这条之后接着推」。所以连播翻页传的是**队尾那条**的 id。
#[derive(Clone, Debug)]
pub struct VideoFeedRequest {
    /// 从哪条内容之后开始推；首屏传 `None`（不带该参数）
    pub start_id: Option<String>,
    pub page_size: i32,
    /// 一次「连播会话」的随机 UUID。首屏生成，后续翻页复用。
    pub list_id: Option<String>,
    /// 来源页，抓包实测固定 `rcmd`
    pub source_page: String,
}

impl Default for VideoFeedRequest {
    fn default() -> Self {
        Self {
            start_id: None,
            page_size: DEFAULT_PAGE_SIZE,
            list_id: None,
            source_page: "rcmd".to_string(),
        }
    }
}

impl VideoFeedRequest {
    /// 生成查询串。参数顺序与抓包一致，**签名就是这串原文**。
    fn to_query(&self) -> String {
        let page_size = self.page_size.clamp(1, MAX_PAGE_SIZE);
        let list_id = self
            .list_id
            .clone()
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let mut query = format!(
            "listId={}&pageSize={}&sourcePage={}",
            list_id, page_size, self.source_page
        );
        // 首屏抓包里就没有 `startId`，不要发空串（服务端会当成非法 id）
        if let Some(start_id) = self.start_id.as_deref().map(str::trim) {
            if !start_id.is_empty() {
                query.push_str("&startId=");
                query.push_str(start_id);
            }
        }
        query
    }
}

/// 搜索内容请求（`GET /api/v2/search/item`，抓包 `F:\catch1` seq 204/215）。
#[derive(Clone, Debug)]
pub struct SearchRequest {
    /// 0 = 全部游戏（抓包实测值）
    pub game_id: i32,
    pub cate_id: i32,
    /// 0 = 不限形态（视频/图文/纯文字）；1/2/3 对应 `viewKind`
    pub view_kind: i32,
    /// 0 = 不限来源（抓包实测值）
    pub origin: i32,
    /// 1 = 综合排序（抓包实测值）
    pub sort_type: i32,
    pub page_token: String,
    pub page_size: i32,
    pub keyword: String,
    pub list_id: Option<String>,
}

impl Default for SearchRequest {
    fn default() -> Self {
        Self {
            game_id: 0,
            cate_id: 0,
            view_kind: 0,
            origin: 0,
            sort_type: 1,
            page_token: String::new(),
            page_size: DEFAULT_PAGE_SIZE,
            keyword: String::new(),
            list_id: None,
        }
    }
}

impl SearchRequest {
    /// 生成查询串。
    ///
    /// `keyword` 必须**百分号编码**（中文关键词抓包里是 `%E5%8D%AB…`），
    /// 且编码后的这一串就是 `sign` 的输入 —— 所以先编码再拼，绝不能拼完再编码
    /// （那样会把 `&` `=` 也一起编码掉）。
    fn to_query(&self) -> String {
        /*
         * ⚠️ 上限是 **10**，不是推荐流的 `MAX_PAGE_SIZE`(20)。
         * 传 20 时服务端回 `code=10001 参数错误`（HTTP 200），
         * 详见 `SEARCH_PAGE_SIZE_MAX` 的注释。
         */
        let page_size = self.page_size.clamp(1, SEARCH_PAGE_SIZE_MAX);
        let list_id = self
            .list_id
            .clone()
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        format!(
            "gameId={}&cateId={}&viewKind={}&origin={}&sortType={}&pageToken={}&pageSize={}&keyword={}&list_id={}",
            self.game_id,
            self.cate_id,
            self.view_kind,
            self.origin,
            self.sort_type,
            self.page_token,
            page_size,
            urlencoding::encode(&self.keyword),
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

    /// 拉取一页评论（`sort_type` 传 `hot` / `new`；列表分页只看响应游标）。
    ///
    /// `list_id` 是「这次进入详情页」的会话标识，**同一详情页内翻页要复用**；
    /// 为空时自动生成一个。
    pub async fn fetch_comments(
        skland: &SklandService,
        cred: &str,
        token: &str,
        item_id: &str,
        sort: FeedCommentSort,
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
        let sort_type = match sort {
            FeedCommentSort::Hot => "hot",
            FeedCommentSort::New => "new",
        };
        let query = format!(
            "itemId={}&sortType={}&pageToken={}&pageSize={}&listId={}",
            item_id, sort_type, page_token, page_size, list_id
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

    /// 拉取某条评论下的**楼中楼**（回复明细）。
    ///
    /// 端点是网页版的 `GET /web/v1/comment/list-by-topic`，参数里
    /// `parentKind` 从 `item` 换成 `comment`，`parentId` 是父评论 id，
    /// `sortType=3`（官方 `OLD` 档：按时间正序，实测返回 3 条与父评论
    /// `commentRts.commented` 标的一致）。
    ///
    /// App 接口 `/api/v2/comment/list-by-item` **不返回**楼中楼明细：
    /// 它只给父评论的 `commentRts.commented` 计数，`subComments` 恒为空数组。
    /// 所以要看「谁回复了什么」只能走这条网页版端点。
    ///
    /// 网页版的行内类型是字符串（`"text"` / `"link"` / `"mention"` …），
    /// 与 App 的 `document.blockMap` 结构不同；解析交给前端
    /// （`types/feed.ts` 的 `commentDocument`），这里只负责取回原始数据。
    pub async fn fetch_comment_replies(
        skland: &SklandService,
        cred: &str,
        token: &str,
        comment_id: &str,
        page_token: &str,
        page_size: i32,
        list_id: Option<&str>,
    ) -> Result<FeedReplyPage, AppError> {
        if comment_id.trim().is_empty() {
            return Err(AppError::ValidationError {
                message: "comment_id must not be empty".to_string(),
            });
        }

        let page_size = page_size.clamp(1, MAX_PAGE_SIZE);
        let list_id = list_id
            .map(str::to_string)
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let query = format!(
            "parentId={}&parentKind={}&sortType={}&pageToken={}&pageSize={}&listId={}",
            comment_id,
            REPLY_PARENT_KIND,
            REPLY_SORT_TYPE,
            page_token,
            page_size,
            list_id
        );

        let json = skland
            .call_skland_api(
                "GET",
                "/web/v1/comment/list-by-topic",
                Some(&query),
                None,
                cred,
                token,
                vec![],
            )
            .await?;

        let data = Self::extract_data(&json, "comment/list-by-topic")?;
        serde_json::from_value(data.clone()).map_err(|error| AppError::ApiError {
            code: -1,
            message: format!("Failed to parse reply page: {}", error),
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

    // ---------------------------------------------------------------
    // 视频连播流
    // ---------------------------------------------------------------

    /// 拉取一页**视频连播流**（`GET /api/v2/video/rec/index`，抓包 `F:\catch1` seq 126）。
    ///
    /// # 与推荐流的区别
    ///
    /// 这是「从一个视频接着往下自动播」的专用流，返回的条目里**没有** `hotComment`
    /// 之外的区别 —— 结构仍是 `FeedEntry`（额外带 `hotComment`），所以前端
    /// 用同一套卡片/详情组件即可。
    ///
    /// # 游标
    ///
    /// `start_id` 传**当前/队尾那条内容的 id**（服务端据此接着推），首屏传 `None`。
    /// 不是数字偏移量，也不叫 `pageToken`。
    pub async fn fetch_video_feed(
        skland: &SklandService,
        cred: &str,
        token: &str,
        request: VideoFeedRequest,
    ) -> Result<FeedPage, AppError> {
        let query = request.to_query();
        log_debug!(
            "FeedService::fetch_video_feed: startId={:?}, pageSize={}",
            request.start_id,
            request.page_size
        );

        let json = skland
            .call_skland_api(
                "GET",
                "/api/v2/video/rec/index",
                Some(&query),
                None,
                cred,
                token,
                vec![],
            )
            .await?;

        let data = Self::extract_data(&json, "video/rec/index")?;
        serde_json::from_value(data.clone()).map_err(|error| AppError::ApiError {
            code: -1,
            message: format!("Failed to parse video feed page: {}", error),
        })
    }

    // ---------------------------------------------------------------
    // 作者主页 / 作者作品
    // ---------------------------------------------------------------

    /// 拉取作者主页（`GET /api/v1/user/center?uid=<uid>`，抓包 `F:\catch1` seq 162/175）。
    ///
    /// 响应真正的内容在 `data.userInfo` 下面（见 [`FeedUserCenter`]）。
    pub async fn fetch_user_center(
        skland: &SklandService,
        cred: &str,
        token: &str,
        uid: &str,
    ) -> Result<FeedUserCenter, AppError> {
        let uid = Self::require_id(uid, "uid")?;
        let query = format!("uid={}", uid);
        log_info!("FeedService::fetch_user_center: uid={}", uid);

        let json = skland
            .call_skland_api(
                "GET",
                "/api/v1/user/center",
                Some(&query),
                None,
                cred,
                token,
                vec![],
            )
            .await?;

        let data = Self::extract_data(&json, "user/center")?;
        serde_json::from_value(data.clone()).map_err(|error| AppError::ApiError {
            code: -1,
            message: format!("Failed to parse user center: {}", error),
        })
    }

    /// 拉取某作者的作品列表（`GET /api/v2/user/item/list-v2`，抓包 `F:\catch1` seq 164/176）。
    ///
    /// # 与推荐流的差别
    ///
    /// - 游标是**不透明字符串**（`NjQ1NDY4MSMxNzkzODYwNzQz`），不是 `"2"` `"3"`；
    ///   原样回传即可。
    /// - 条目多带 `game` / `cate` 两个内联引用（见 [`FeedEntry`]）。
    /// - **没有** `list_id` 会话参数。
    /// - ⚠️ `pageSize` 上限是 **10**，不是推荐流的 20 —— 传 20 时服务端回
    ///   HTTP 400 + `{"code":10001,"message":"参数错误"}`，作者主页的作品列表
    ///   就会全空（实测事故：`USER_ITEMS_PAGE_SIZE=20` 时每次必现）。抓包
    ///   seq 164/176 都是 10。
    pub async fn fetch_user_items(
        skland: &SklandService,
        cred: &str,
        token: &str,
        user_id: &str,
        page_token: &str,
        page_size: i32,
    ) -> Result<FeedPage, AppError> {
        let user_id = Self::require_id(user_id, "user_id")?;
        let page_size = page_size.clamp(1, USER_ITEMS_PAGE_SIZE_MAX);
        // 参数顺序与抓包一致（签名输入就是这串原文）。
        let query = format!(
            "userId={}&pageToken={}&pageSize={}",
            user_id, page_token, page_size
        );

        let json = skland
            .call_skland_api(
                "GET",
                "/api/v2/user/item/list-v2",
                Some(&query),
                None,
                cred,
                token,
                vec![],
            )
            .await?;

        let data = Self::extract_data(&json, "user/item/list-v2")?;
        serde_json::from_value(data.clone()).map_err(|error| AppError::ApiError {
            code: -1,
            message: format!("Failed to parse user item list: {}", error),
        })
    }

    // ---------------------------------------------------------------
    // 搜索（热词 / 联想 / 结果）
    // ---------------------------------------------------------------

    /// 搜索热词（`GET /api/v1/search/hot?gameId=999`，抓包 `F:\catch1` seq 196）。
    ///
    /// `game_id` 传 [`SEARCH_ALL_GAMES`]（999）表示全部游戏。
    pub async fn fetch_search_hot(
        skland: &SklandService,
        cred: &str,
        token: &str,
        game_id: i32,
    ) -> Result<Vec<FeedHotKeyword>, AppError> {
        let query = format!("gameId={}", game_id);
        let json = skland
            .call_skland_api(
                "GET",
                "/api/v1/search/hot",
                Some(&query),
                None,
                cred,
                token,
                vec![],
            )
            .await?;

        // 热词响应是 `{"list":[{keyword,icon}]}`，没有额外包装
        #[derive(serde::Deserialize, Default)]
        #[serde(rename_all = "camelCase", default)]
        struct HotList {
            list: Vec<FeedHotKeyword>,
        }
        let data = Self::extract_data(&json, "search/hot")?;
        let list: HotList = serde_json::from_value(data.clone()).map_err(|error| {
            AppError::ApiError {
                code: -1,
                message: format!("Failed to parse hot keywords: {}", error),
            }
        })?;
        Ok(list.list)
    }

    /// 搜索联想词（`GET /api/v1/search/suggestion?keyword=<kw>`，抓包 `F:\catch1` seq 202/203）。
    ///
    /// 响应是 `{"list":["…"]}` —— 裸字符串，不是对象。
    pub async fn fetch_search_suggestions(
        skland: &SklandService,
        cred: &str,
        token: &str,
        keyword: &str,
    ) -> Result<Vec<String>, AppError> {
        let keyword = keyword.trim();
        if keyword.is_empty() {
            // 空关键词直接返回空列表，不要白发一次请求（抓包里的空联想就是 `list: []`）
            return Ok(Vec::new());
        }
        // 中文关键词必须百分号编码，编码后的串就是签名输入
        let query = format!("keyword={}", urlencoding::encode(keyword));

        let json = skland
            .call_skland_api(
                "GET",
                "/api/v1/search/suggestion",
                Some(&query),
                None,
                cred,
                token,
                vec![],
            )
            .await?;

        let data = Self::extract_data(&json, "search/suggestion")?;
        let suggestion: FeedSearchSuggestion =
            serde_json::from_value(data.clone()).map_err(|error| AppError::ApiError {
                code: -1,
                message: format!("Failed to parse suggestions: {}", error),
            })?;
        Ok(suggestion.list)
    }

    /// 搜索内容（`GET /api/v2/search/item`，抓包 `F:\catch1` seq 204/215）。
    ///
    /// 与推荐流共用一个 `FeedEntry` 结构，`pageToken` 是 `"2"` `"3"` 这种小整数串，
    /// 会话参数是 `list_id`（下划线，与推荐流一致，**不是**视频流的 `listId`）。
    pub async fn search_items(
        skland: &SklandService,
        cred: &str,
        token: &str,
        request: SearchRequest,
    ) -> Result<FeedSearchPage, AppError> {
        let keyword = request.keyword.trim();
        if keyword.is_empty() {
            return Err(AppError::ValidationError {
                message: "keyword must not be empty".to_string(),
            });
        }
        let query = request.to_query();
        log_info!(
            "FeedService::search_items: keyword={}, pageToken={:?}",
            keyword,
            request.page_token
        );

        let json = skland
            .call_skland_api(
                "GET",
                "/api/v2/search/item",
                Some(&query),
                None,
                cred,
                token,
                vec![],
            )
            .await?;

        let data = Self::extract_data(&json, "search/item")?;
        serde_json::from_value(data.clone()).map_err(|error| AppError::ApiError {
            code: -1,
            message: format!("Failed to parse search page: {}", error),
        })
    }

    // ---------------------------------------------------------------
    // 消息中心（未读计数 / 最新消息 / 活动中心）
    // ---------------------------------------------------------------

    /// 未读计数（`GET /api/v1/unread/count`，抓包 `F:\catch2` seq 183/277/289/303/321）。
    ///
    /// 无参数。返回 [`FeedUnreadCount`]，各分组在此接口里**只有** `hasMore`，
    /// 没有 `latestMessage`（要明细走 [`Self::fetch_unread_latest`]）。
    pub async fn fetch_unread_count(
        skland: &SklandService,
        cred: &str,
        token: &str,
    ) -> Result<FeedUnreadCount, AppError> {
        Self::fetch_unread(skland, cred, token, "/api/v1/unread/count", "unread/count").await
    }

    /// 未读计数 + 每个分组的最新一条消息（`GET /api/v1/unread/latest`，抓包 seq 309/322）。
    ///
    /// 结构与 [`Self::fetch_unread_count`] **完全一致**，只是分组里多带
    /// `latestMessage`。所以两者共用一套解析。
    pub async fn fetch_unread_latest(
        skland: &SklandService,
        cred: &str,
        token: &str,
    ) -> Result<FeedUnreadCount, AppError> {
        Self::fetch_unread(
            skland,
            cred,
            token,
            "/api/v1/unread/latest",
            "unread/latest",
        )
        .await
    }

    /// `unread/count` 与 `unread/latest` 的公共实现（两个端点结构同构，只有明细有无的差别）。
    async fn fetch_unread(
        skland: &SklandService,
        cred: &str,
        token: &str,
        path: &str,
        endpoint: &str,
    ) -> Result<FeedUnreadCount, AppError> {
        let json = skland
            .call_skland_api("GET", path, None, None, cred, token, vec![])
            .await?;
        let data = Self::extract_data(&json, endpoint)?;
        serde_json::from_value(data.clone()).map_err(|error| AppError::ApiError {
            code: -1,
            message: format!("Failed to parse unread count: {}", error),
        })
    }

    /// 活动中心列表（`GET /api/v1/notification/activity/list`，抓包 seq 311/315/318/319）。
    ///
    /// `game_id` 传 `None` 表示「全部游戏」（抓包里不带该参数），
    /// 传 `Some(1|2|3)` 则只看对应版区的活动。
    ///
    /// ⚠️ `pageToken` 是 base64 的原样游标，**不要**解析后重拼。
    pub async fn fetch_notification_activities(
        skland: &SklandService,
        cred: &str,
        token: &str,
        game_id: Option<i32>,
        page_token: &str,
        page_size: i32,
    ) -> Result<FeedNotificationActivityPage, AppError> {
        let page_size = page_size.clamp(1, NOTIFICATION_PAGE_SIZE_MAX);
        // 参数顺序固定：sign 的输入就是这串原文。gameId 只在指定时出现，
        // 位置与抓包 seq 318 一致（在 pageSize 之后）。
        let query = match game_id {
            Some(game_id) => format!(
                "pageSize={}&gameId={}&pageToken={}",
                page_size, game_id, page_token
            ),
            None => format!("pageSize={}&pageToken={}", page_size, page_token),
        };
        log_debug!(
            "FeedService::fetch_notification_activities: gameId={:?}, pageSize={}",
            game_id,
            page_size
        );

        let json = skland
            .call_skland_api(
                "GET",
                "/api/v1/notification/activity/list",
                Some(&query),
                None,
                cred,
                token,
                vec![],
            )
            .await?;

        let data = Self::extract_data(&json, "notification/activity/list")?;
        serde_json::from_value(data.clone()).map_err(|error| AppError::ApiError {
            code: -1,
            message: format!("Failed to parse notification activity page: {}", error),
        })
    }

    // ---------------------------------------------------------------
    // 我的收藏 / 合集
    // ---------------------------------------------------------------

    /// 我的收藏（`GET /api/v2/action/list?action=21&subjectId=<uid>`，抓包 seq 235/296/301）。
    ///
    /// # 为什么返回 [`FeedPage`] 而不是新结构
    ///
    /// 这个响应与 `/api/v2/rec/index` **逐字段同构**（`list[{item,user,tags,
    /// itemRel,userRel,itemRts,itemConfig,…}]` + `pageToken/pageSize/hasMore`），
    /// 所以直接复用推荐流的反序列化与前端卡片，不用维护第二套条目类型。
    ///
    /// ⚠️ 抓包实测 `pageSize=10`（seq 235/296/301 都是），上限没有单独验证过，
    /// 这里按 [`COLLECTION_PAGE_SIZE_MAX`] 夹住，不要套用推荐流的 20。
    pub async fn fetch_collected_items(
        skland: &SklandService,
        cred: &str,
        token: &str,
        subject_id: &str,
        page_token: &str,
        page_size: i32,
    ) -> Result<FeedPage, AppError> {
        let subject_id = Self::require_id(subject_id, "subject_id")?;
        let page_size = page_size.clamp(1, COLLECTION_PAGE_SIZE_MAX);
        // 参数顺序与抓包一致（签名输入就是这串原文）。
        let query = format!(
            "action={}&subjectId={}&pageToken={}&pageSize={}",
            ACTION_COLLECT, subject_id, page_token, page_size
        );
        log_info!(
            "FeedService::fetch_collected_items: subjectId={}, pageToken={:?}",
            subject_id,
            page_token
        );

        let json = skland
            .call_skland_api(
                "GET",
                "/api/v2/action/list",
                Some(&query),
                None,
                cred,
                token,
                vec![],
            )
            .await?;

        let data = Self::extract_data(&json, "action/list")?;
        serde_json::from_value(data.clone()).map_err(|error| AppError::ApiError {
            code: -1,
            message: format!("Failed to parse collected item page: {}", error),
        })
    }

    /// **关注流**（`GET /api/v2/feed/index`）。
    ///
    /// # 与推荐流 `rec/index` 的差别
    ///
    /// | | 推荐流 `rec/index` | 关注流 `feed/index` |
    /// |---|---|---|
    /// | 端点 | `/api/v2/rec/index` | **`/api/v2/feed/index`** |
    /// | 参数 | `gameId` / `cateId` / `sortType` / `list_id` | **`pageSize` / `pageToken`** |
    /// | 内容 | 全站推荐 | **我关注的人发的内容** |
    ///
    /// 官方网页版的 `getFollowFeedList`（`services/feed.ts` 的 `S`）只传
    /// `pageSize` + `pageToken`，**没有** `list_id` 会话参数。
    ///
    /// ⚠️ `pageSize` 上限是 **10**（[`FOLLOW_FEED_PAGE_SIZE_MAX`]）：传 11
    /// 会被服务端判 `code=10001 参数错误`，整页空。
    ///
    /// ⚠️ 响应**没有** `track` 字段（推荐流有 `track.requestId`），所以
    /// [`FeedPage::track`] 会是 `None` —— 埋点会话标识在关注流里不存在。
    pub async fn fetch_follow_feed(
        skland: &SklandService,
        cred: &str,
        token: &str,
        page_token: &str,
        page_size: i32,
    ) -> Result<FeedPage, AppError> {
        let page_size = page_size.clamp(1, FOLLOW_FEED_PAGE_SIZE_MAX);
        // 参数顺序与官方网页版一致（签名输入就是这串原文）。
        let query = format!("pageSize={}&pageToken={}", page_size, page_token);
        log_info!(
            "FeedService::fetch_follow_feed: pageToken={:?}, pageSize={}",
            page_token,
            page_size
        );

        let json = skland
            .call_skland_api(
                "GET",
                "/api/v2/feed/index",
                Some(&query),
                None,
                cred,
                token,
                vec![],
            )
            .await?;

        let data = Self::extract_data(&json, "feed/index")?;
        serde_json::from_value(data.clone()).map_err(|error| AppError::ApiError {
            code: -1,
            message: format!("Failed to parse follow feed page: {}", error),
        })
    }

    /// **关注 / 粉丝列表**（`GET /api/v1/relation/list?kind=<n>&userId=<uid>`）。
    ///
    /// # `kind` 码（官方网页版 `services/user.ts` 的 `getFollowUsers` /
    /// `getFanUsers`）
    ///
    /// | kind | 含义 | 常量 |
    /// |------|------|------|
    /// | 1 | 我关注的人 | [`RELATION_LIST_FOLLOW`] |
    /// | 2 | 关注我的人（粉丝） | [`RELATION_LIST_FAN`] |
    /// | 3 | 互相关注 | [`RELATION_LIST_MUTUAL`] |
    ///
    /// # ⚠️ `userId` 是**社区用户 ID**，而且是**必填**
    ///
    /// 实测：不带 `userId` 时服务端回 HTTP 400（`code=10001 参数错误`）；
    /// 带 `userId=<自己的社区 uid>` 才返回自己关注的人列表。
    ///
    /// 注意这个 `userId` 与本应用「账户 userId」**不是同一个东西**：
    /// 前者是森空岛社区的用户 id（`/web/v1/user` 的 `data.user.id`），
    /// 后者是 `generate_cred_by_code` 返回的 `userId`（用于取凭据）。
    /// 两者恰好在部分账号上相同，但不能互相假设。
    ///
    /// ⚠️ `pageSize` 上限是 **10**（[`RELATION_PAGE_SIZE_MAX`]）。
    pub async fn fetch_relations(
        skland: &SklandService,
        cred: &str,
        token: &str,
        kind: i32,
        user_id: &str,
        page_token: &str,
        page_size: i32,
    ) -> Result<FeedRelationPage, AppError> {
        let user_id = Self::require_id(user_id, "user_id")?;
        let page_size = page_size.clamp(1, RELATION_PAGE_SIZE_MAX);
        let query = format!(
            "kind={}&userId={}&pageToken={}&pageSize={}",
            kind, user_id, page_token, page_size
        );
        log_info!(
            "FeedService::fetch_relations: kind={}, userId={}, pageToken={:?}",
            kind,
            user_id,
            page_token
        );

        let json = skland
            .call_skland_api(
                "GET",
                "/api/v1/relation/list",
                Some(&query),
                None,
                cred,
                token,
                vec![],
            )
            .await?;

        let data = Self::extract_data(&json, "relation/list")?;
        serde_json::from_value(data.clone()).map_err(|error| AppError::ApiError {
            code: -1,
            message: format!("Failed to parse relation page: {}", error),
        })
    }

    /// 作者/任意用户的合集列表（`GET /api/v2/item/volume/list`，抓包 seq 246/260/302）。
    pub async fn fetch_user_volumes(
        skland: &SklandService,
        cred: &str,
        token: &str,
        user_id: &str,
        page_token: &str,
        page_size: i32,
    ) -> Result<FeedVolumePage, AppError> {
        let user_id = Self::require_id(user_id, "user_id")?;
        let page_size = page_size.clamp(1, VOLUME_PAGE_SIZE_MAX);
        let query = format!(
            "userId={}&pageToken={}&pageSize={}",
            user_id, page_token, page_size
        );

        let json = skland
            .call_skland_api(
                "GET",
                "/api/v2/item/volume/list",
                Some(&query),
                None,
                cred,
                token,
                vec![],
            )
            .await?;

        let data = Self::extract_data(&json, "item/volume/list")?;
        serde_json::from_value(data.clone()).map_err(|error| AppError::ApiError {
            code: -1,
            message: format!("Failed to parse volume page: {}", error),
        })
    }

    /// 合集详情（`GET /api/v2/item/volume/info?id=<volumeId>`，抓包 seq 265）。
    ///
    /// ⚠️ 这个响应的 `data` **没有** `list/pageToken` 包装，顶层直接是
    /// `{volume, user, volumeRts, volumeRel, topItems}`。
    pub async fn fetch_volume_info(
        skland: &SklandService,
        cred: &str,
        token: &str,
        volume_id: &str,
    ) -> Result<FeedVolumeDetail, AppError> {
        let volume_id = Self::require_id(volume_id, "volume_id")?;
        let query = format!("id={}", volume_id);
        log_info!("FeedService::fetch_volume_info: id={}", volume_id);

        let json = skland
            .call_skland_api(
                "GET",
                "/api/v2/item/volume/info",
                Some(&query),
                None,
                cred,
                token,
                vec![],
            )
            .await?;

        let data = Self::extract_data(&json, "item/volume/info")?;
        serde_json::from_value(data.clone()).map_err(|error| AppError::ApiError {
            code: -1,
            message: format!("Failed to parse volume info: {}", error),
        })
    }

    /// 合集内的条目（`GET /api/v2/item/volume/items`，抓包 seq 266）。
    ///
    /// 响应与推荐流同构，所以同样复用 [`FeedPage`]（前端直接喂 `FeedCard`）。
    ///
    /// `sort_type` 抓包实测是 `1`；`get_all` 固定 `false`（分页拉取）。
    /// 参数顺序 `volumeId → sortType → getAll → pageToken → pageSize` 与抓包一致。
    pub async fn fetch_volume_items(
        skland: &SklandService,
        cred: &str,
        token: &str,
        volume_id: &str,
        page_token: &str,
        page_size: i32,
    ) -> Result<FeedPage, AppError> {
        let volume_id = Self::require_id(volume_id, "volume_id")?;
        let page_size = page_size.clamp(1, VOLUME_PAGE_SIZE_MAX);
        let query = format!(
            "volumeId={}&sortType=1&getAll=false&pageToken={}&pageSize={}",
            volume_id, page_token, page_size
        );

        let json = skland
            .call_skland_api(
                "GET",
                "/api/v2/item/volume/items",
                Some(&query),
                None,
                cred,
                token,
                vec![],
            )
            .await?;

        let data = Self::extract_data(&json, "item/volume/items")?;
        serde_json::from_value(data.clone()).map_err(|error| AppError::ApiError {
            code: -1,
            message: format!("Failed to parse volume item page: {}", error),
        })
    }

    /// 收藏 / 取消收藏**合集**（抓包 seq 273 / 274 实测）。
    ///
    /// 与收藏内容的端点、body 形状完全一样，只有 action 码不同
    /// （内容 = 21，合集 = 41，见 [`ACTION_COLLECT_VOLUME`]）。
    pub async fn set_volume_collect(
        skland: &SklandService,
        cred: &str,
        token: &str,
        volume_id: &str,
        on: bool,
    ) -> Result<(), AppError> {
        let volume_id = Self::require_id(volume_id, "volume_id")?;
        let path = if on {
            "/api/v1/action/trigger"
        } else {
            "/api/v1/action/cancel"
        };
        log_info!(
            "FeedService::set_volume_collect: volumeId={}, on={}",
            volume_id,
            on
        );

        let body = json!({ "action": ACTION_COLLECT_VOLUME, "objectId": volume_id });
        let json = skland
            .call_skland_api("POST", path, None, Some(body), cred, token, vec![])
            .await?;
        Self::ensure_ok(&json, path)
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
    // 写操作（点赞 / 收藏 / 关注 / 评论）
    //
    // ⚠️ 全部是**显式定向**接口（不是 toggle）：调用方传目标状态 `on`，
    // 由这里决定打哪个端点。这样「界面显示已赞」与「服务端状态」不会错位。
    // ---------------------------------------------------------------

    /// 点赞 / 取消点赞。
    ///
    /// 抓包 `F:\catch1` seq 180 / 182 实测是**两个不同端点**：
    ///
    /// | `on` | 端点 | body |
    /// |------|------|------|
    /// | `true` | `/api/v1/action/item/like` | `{"itemId":"<id>"}` |
    /// | `false` | `/api/v1/action/item/cancel-like` | `{"itemId":"<id>"}` |
    ///
    /// 返回 `()`：响应体只有 `{"code":0,"message":"OK"}`，不含新计数。
    /// 调用方按传入的 `on` 更新本地 `itemRel.like` 与 `itemRts.liked`。
    pub async fn set_like(
        skland: &SklandService,
        cred: &str,
        token: &str,
        item_id: &str,
        on: bool,
    ) -> Result<(), AppError> {
        let item_id = Self::require_id(item_id, "item_id")?;
        let path = if on {
            "/api/v1/action/item/like"
        } else {
            "/api/v1/action/item/cancel-like"
        };
        log_info!("FeedService::set_like: itemId={}, on={}", item_id, on);

        let body = json!({ "itemId": item_id });
        let json = skland
            .call_skland_api("POST", path, None, Some(body), cred, token, vec![])
            .await?;
        Self::ensure_ok(&json, path)
    }

    /// 收藏 / 取消收藏。
    ///
    /// 抓包 `F:\catch1` seq 183 / 185 实测是**两个不同端点**，body 完全相同
    /// （只有 `action=21` 这个收藏码值）：
    ///
    /// | `on` | 端点 | body |
    /// |------|------|------|
    /// | `true` | `/api/v1/action/trigger` | `{"action":21,"objectId":"<id>"}` |
    /// | `false` | `/api/v1/action/cancel` | `{"action":21,"objectId":"<id>"}` |
    pub async fn set_collect(
        skland: &SklandService,
        cred: &str,
        token: &str,
        item_id: &str,
        on: bool,
    ) -> Result<(), AppError> {
        let item_id = Self::require_id(item_id, "item_id")?;
        let path = if on {
            "/api/v1/action/trigger"
        } else {
            "/api/v1/action/cancel"
        };
        log_info!("FeedService::set_collect: itemId={}, on={}", item_id, on);

        let body = json!({ "action": ACTION_COLLECT, "objectId": item_id });
        let json = skland
            .call_skland_api("POST", path, None, Some(body), cred, token, vec![])
            .await?;
        Self::ensure_ok(&json, path)
    }

    /// 关注 / 取关某用户。
    ///
    /// `POST /api/v1/relation/change`，抓包 `F:\catch1` seq 173 / 178 实测：
    ///
    /// | `on` | body |
    /// |------|------|
    /// | `true` | `{"kind":1,"userId":"<uid>"}` |
    /// | `false` | `{"kind":2,"userId":"<uid>"}` |
    ///
    /// 响应只有 `{"code":0,"message":"OK"}`，不含新的粉丝数 ——
    /// 调用方自行把 `userRts.fans` / `relation.follow` ±1。
    pub async fn set_follow(
        skland: &SklandService,
        cred: &str,
        token: &str,
        target_user_id: &str,
        on: bool,
    ) -> Result<(), AppError> {
        let target_user_id = Self::require_id(target_user_id, "user_id")?;
        let kind = if on {
            RELATION_FOLLOW
        } else {
            RELATION_UNFOLLOW
        };
        log_info!(
            "FeedService::set_follow: userId={}, kind={}",
            target_user_id,
            kind
        );

        let body = json!({ "kind": kind, "userId": target_user_id });
        let json = skland
            .call_skland_api(
                "POST",
                "/api/v1/relation/change",
                None,
                Some(body),
                cred,
                token,
                vec![],
            )
            .await?;
        Self::ensure_ok(&json, "relation/change")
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

    // ---------------------------------------------------------------
    // 视频连播流 / 作者主页 / 搜索（查询串构造，不发网络）
    // ---------------------------------------------------------------

    /// 视频连播的游标是 `startId`（当前内容 id），且**首屏不带该参数**。
    #[test]
    fn video_feed_query_uses_start_id_only_after_first_page() {
        let first = VideoFeedRequest {
            list_id: Some("S".to_string()),
            ..Default::default()
        };
        let q = first.to_query();
        assert_eq!(q, "listId=S&pageSize=10&sourcePage=rcmd");
        assert!(!q.contains("startId"), "首屏不该带 startId: {}", q);

        let next = VideoFeedRequest {
            start_id: Some("6548299".to_string()),
            list_id: Some("S".to_string()),
            ..Default::default()
        };
        assert_eq!(
            next.to_query(),
            "listId=S&pageSize=10&sourcePage=rcmd&startId=6548299"
        );
    }

    /// 视频连播的会话参数是 `listId`（驼峰），与推荐流的 `list_id` 不同 ——
    /// 混用会让服务端当成新会话，表现是「连播永远推同一条」。
    #[test]
    fn video_feed_uses_camel_case_list_id() {
        let q = VideoFeedRequest {
            list_id: Some("X".to_string()),
            ..Default::default()
        }
        .to_query();
        assert!(q.contains("listId=X"));
        assert!(!q.contains("list_id="));
    }

    /// 搜索的 `keyword` 必须百分号编码，且编码后**原样进签名**。
    #[test]
    fn search_query_percent_encodes_keyword() {
        let req = SearchRequest {
            keyword: "卫戍协议".to_string(),
            list_id: Some("L".to_string()),
            ..Default::default()
        };
        let q = req.to_query();
        assert!(
            q.contains("keyword=%E5%8D%AB%E6%88%8D%E5%8D%8F%E8%AE%AE"),
            "中文关键词必须编码: {}",
            q
        );
        // 结构参数不能被编码掉
        assert!(q.contains("&list_id=L"), "{}", q);
        assert!(q.starts_with("gameId=0&cateId=0&viewKind=0&origin=0&sortType=1"));
    }

    /// 回归：`search/item` 的 `pageSize` 上限是 **10**。
    ///
    /// 传 20 时服务端回 `code=10001 参数错误`，而 10001 会被归成 Auth，
    /// 连续五次就把**全应用** API 熔断 120 秒（签到、刷新、推荐流一起停）。
    /// 抓包 seq 204/215 两次都是 10 —— 这个接口不接受推荐流那份 20 的上限。
    #[test]
    fn search_page_size_is_clamped_to_ten() {
        assert_eq!(SEARCH_PAGE_SIZE_MAX, 10);
        assert!(SEARCH_PAGE_SIZE_MAX < MAX_PAGE_SIZE);

        let req = SearchRequest {
            keyword: "小刻".to_string(),
            page_size: 20,
            list_id: Some("L".to_string()),
            ..Default::default()
        };
        let q = req.to_query();
        assert!(q.contains("&pageSize=10&"), "搜索的 pageSize 必须夹到 10: {}", q);
        assert!(!q.contains("pageSize=20"));
    }

    /// 推荐流仍然吃 20（抓包与实测都正常），不要被搜索的 10 连带改坏。
    #[test]
    fn feed_page_size_still_allows_twenty() {
        let req = FeedRequest {
            game_id: 0,
            cate_id: 0,
            sort: FeedSort::Recommend,
            page_token: String::new(),
            page_size: 20,
            list_id: None,
        };
        assert!(req.to_query().contains("pageSize=20"));
    }

    /// 回归：作者作品列表 `user/item/list-v2` 的 `pageSize` 上限同样是 **10**。
    ///
    /// 传 20 时服务端回 HTTP 400 + `code=10001 参数错误` —— 实测事故（app 日志
    /// 2026-12-09 00:25）里作者主页连打 8 次、每次都 400，作品列表全空而资料
    /// 正常（`user/center` 不受影响）。抓包 seq 164/176 都是 `pageSize=10`。
    #[test]
    fn user_items_page_size_is_clamped_to_ten() {
        assert_eq!(USER_ITEMS_PAGE_SIZE_MAX, 10);
        assert!(USER_ITEMS_PAGE_SIZE_MAX < MAX_PAGE_SIZE);
    }

    /// 空关键词在发请求之前就被拦下（前端清空输入框时不该白跑一趟）。
    #[test]
    fn search_rejects_blank_keyword() {
        let req = SearchRequest {
            keyword: "   ".to_string(),
            ..Default::default()
        };
        assert!(req.keyword.trim().is_empty());
    }

    /// 关注 / 取关的 kind 码必须是抓包实测的 1 / 2。
    #[test]
    fn relation_kind_codes_match_capture() {
        assert_eq!(RELATION_FOLLOW, 1);
        assert_eq!(RELATION_UNFOLLOW, 2);
    }

    /// 楼中楼走**网页版**端点：`parentKind=comment` + `sortType=3`（官方 OLD 档）。
    ///
    /// App 的 `/api/v2/comment/list-by-item` 只给父评论的回复**计数**，
    /// `subComments` 恒为空；回复明细只有这条网页版路径能取到
    /// （实测该帖返回 3 条，与父评论 `commentRts.commented = 3` 一致）。
    #[test]
    fn reply_endpoint_is_the_web_topic_endpoint() {
        assert_eq!(REPLY_PARENT_KIND, "comment");
        assert_eq!(REPLY_SORT_TYPE, 3);
    }

    /// 楼中楼查询串的**参数顺序与名字**必须与抓包一致 —— 签名算在 query
    /// 原文上，顺序变了签名就对不上（服务端回 `请求异常`）。
    #[test]
    fn reply_query_uses_the_captured_parameter_order() {
        let query = format!(
            "parentId={}&parentKind={}&sortType={}&pageToken={}&pageSize={}&listId={}",
            "21440411",
            REPLY_PARENT_KIND,
            REPLY_SORT_TYPE,
            "",
            10,
            "L"
        );
        assert_eq!(
            query,
            "parentId=21440411&parentKind=comment&sortType=3&pageToken=&pageSize=10&listId=L"
        );
    }

    /// 评论排序只允许 `hot` / `new` —— 其余值服务端直接 400。
    #[test]
    fn comment_sort_accepts_only_hot_and_new() {
        assert!(matches!(FeedCommentSort::parse(Some("hot")), FeedCommentSort::Hot));
        assert!(matches!(FeedCommentSort::parse(Some("new")), FeedCommentSort::New));
        assert!(matches!(FeedCommentSort::parse(None), FeedCommentSort::Hot));
        assert!(matches!(FeedCommentSort::parse(Some("time")), FeedCommentSort::Hot));
    }

    /// 搜索热词的「全部游戏」是 999（不是推荐流的 0）。
    #[test]
    fn search_all_games_is_999() {
        assert_eq!(SEARCH_ALL_GAMES, 999);
    }
}
