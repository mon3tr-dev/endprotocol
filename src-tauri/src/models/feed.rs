//! 森空岛首页媒体推送（推荐流）的数据模型
//!
//! 字段全部来自真实抓包（`GET /api/v2/rec/index`、`GET /api/v2/item`、
//! `GET /api/v2/comment/list-by-item`），详见 `docs/feed_api.md`。
//!
//! # 反序列化约定
//!
//! 森空岛服务端有两处「反直觉」的类型，必须逐字段处理：
//!
//! 1. **几乎所有 ID / 计数 / 时间戳都是字符串**（`"id": "6539889"`、
//!    `"liked": "19248"`、`"createdAtTs": "1796378027"`），但 `gameId` / `cateId`
//!    / `viewKind` 又是数字。所以这里不整体 `rename_all` 成某种类型，而是让
//!    serde 按字段声明走，字符串字段统一给 `String` + `#[serde(default)]`。
//! 2. **图片的 `width` / `height` / `size` 也是字符串**（`"4000"`），不要当数字。
//!
//! 所有结构体都加了 `#[serde(default)]`：任何一个字段缺失/类型不符都不应该让
//! 整条内容反序列化失败（列表里一条坏数据不该白屏）。可选字段用
//! `Option<T>` + `skip_serializing_if`，前端拿到的 JSON 更干净。

use serde::{Deserialize, Deserializer, Serialize};

fn default_zero_i32() -> i32 {
    0
}

/// 把「数字或字符串」统一反序列化成 `String`。
///
/// # 为什么需要它
///
/// 同一批接口里数字字段的类型**不统一**，而且服务端还在两批接口之间改了风格：
///
/// | 位置 | 抓包里的类型 |
/// |------|--------------|
/// | 内容 `cover.width` | 字符串 `"4000"` |
/// | **通知** `cover.width` | 数字 `692` |
/// | 通知 `startAtTs` | 数字 `1797330600` |
/// | 通知 `activityStartAtTs` | 字符串 `"1797264000"` |
///
/// 逐个字段写死类型会在下次服务端改风格时整条反序列化失败（列表直接空）。
/// 这里统一按「能转成字符串就转」处理：前端只需要一种类型，也就不会出现
/// `"19248" > 10000` 这种字符串比较的坑（前端用 `toCount()` 显式转数字）。
fn de_string_or_number<'de, D>(deserializer: D) -> Result<String, D::Error>
where
    D: Deserializer<'de>,
{
    let value = Option::<serde_json::Value>::deserialize(deserializer)?;
    Ok(match value {
        None | Some(serde_json::Value::Null) => String::new(),
        Some(serde_json::Value::String(text)) => text,
        Some(serde_json::Value::Number(number)) => number.to_string(),
        Some(serde_json::Value::Bool(flag)) => flag.to_string(),
        // 数组/对象出现在标量位置属于服务端异常，按空串处理而不是整条报错
        Some(_) => String::new(),
    })
}

/// `GET /api/v2/rec/index` 的 `data`
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedPage {
    pub list: Vec<FeedEntry>,
    /// 下一页游标；原样回传即可。空串表示没有下一页。
    pub page_token: String,
    pub page_size: i32,
    pub has_more: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub track: Option<FeedTrack>,
}

/// 一次「推荐会话」的标识。
///
/// `requestId` 会被客户端原样塞进埋点的 `item_request_id`，用于把
/// 「这次给你排的顺序」和「你实际看了/点了哪些」关联起来训练推荐模型。
/// EndProtocol 只读浏览时**保留**该字段（便于将来对齐），但**不上报埋点**。
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedTrack {
    pub request_id: String,
}

/// 推荐流里的一条内容。
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedEntry {
    pub item: FeedItem,
    pub user: FeedUser,
    pub tags: Vec<FeedTag>,
    /// 我是否点过赞 / 收藏
    pub item_rel: FeedItemRel,
    pub user_rel: FeedUserRel,
    /// 互动计数
    pub item_rts: FeedItemRts,
    pub item_config: FeedItemConfig,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recommendation_labels: Option<Vec<serde_json::Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name_cards_info: Option<serde_json::Value>,
    /// 所属游戏（**只有** `/api/v2/user/item/list-v2` 的条目带这个字段）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub game: Option<FeedGameRef>,
    /// 所属分区（同上，只有作者作品列表带）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cate: Option<FeedCateRef>,
    /// 热门评论（**只有** `/api/v2/video/rec/index` 的条目带这个字段）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hot_comment: Option<FeedCommentEntry>,
}

/// 条目里内联的「游戏」引用（`{ "gameId": 3, "name": "明日方舟：终末地" }`）
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedGameRef {
    pub game_id: i32,
    pub name: String,
}

/// 条目里内联的「分区」引用（`{ "id": 33, "name": "…" }`）
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedCateRef {
    pub id: i64,
    pub name: String,
}

/// 内容主体。
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedItem {
    pub id: String,
    pub user_id: String,
    /// 数字：1=明日方舟 3=终末地 100/101=社区（见 `docs/feed_api.md` §5）
    pub game_id: i32,
    /// 分区 ID
    pub cate_id: i32,
    /// 1=视频 2=图片帖（图集）3=文字帖（正文可能有 image 块）
    pub view_kind: i32,
    pub origin: i32,
    pub repost: i32,
    pub source: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover: Option<FeedImage>,
    /// 图片帖的图集；文字帖正文图片由 document 按块顺序展示，视频帖也可能带封面元数据。
    pub image_list: Vec<FeedImage>,
    pub video_list: Vec<FeedVideo>,
    /// 正文富文本。**列表页通常为空**，详情页才有内容。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub document: Option<FeedDocument>,
    pub caption: Vec<serde_json::Value>,
    pub tag_ids: Vec<i64>,
    pub status: i32,
    pub operation_status: i32,
    pub audit_status: i32,
    pub modifiable: i32,
    /// 秒级时间戳（**字符串**）
    pub created_at_ts: String,
    pub updated_at_ts: String,
    pub latest_reply_at_ts: String,
    pub first_ip_location: String,
    pub latest_ip_location: String,
    pub moderator_recommend: i32,
    pub download_enable: i32,
    pub published_at_ts: String,
    pub pre_publish_on: bool,
    pub thumbnail: String,
    pub is_aigc_statement_on: bool,
    pub content_category_id: i32,
}

/// 图片（`cover` / `imageList[]` / `video.cover`）
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedImage {
    pub id: String,
    pub url: String,
    /// **字符串**形式的宽/高/字节数
    pub width: String,
    pub height: String,
    pub size: String,
    pub format: String,
    pub kind: String,
    pub description: String,
    /// 预置的 CDN 缩放档位（origin / halfScreen / fullScreen / thirdScreen / fullScreenLandscape）
    pub infos: Vec<FeedImageInfo>,
    pub is_aigc: bool,
}

impl FeedImage {
    /// 取指定 `style` 的缩放 URL，缺失时回退到原图。
    ///
    /// 列表缩略图建议用 [`Self::thumbnail_url`]，避免拉 4000×6000 原图。
    pub fn url_for_style(&self, style: &str) -> &str {
        self.infos
            .iter()
            .find(|info| info.style == style && !info.url.is_empty())
            .map(|info| info.url.as_str())
            .unwrap_or(&self.url)
    }

    /// 列表缩略图：优先 `thirdScreen`（386×580），其次 `halfScreen`，最后原图。
    pub fn thumbnail_url(&self) -> &str {
        for style in ["thirdScreen", "halfScreen"] {
            if let Some(info) = self
                .infos
                .iter()
                .find(|i| i.style == style && !i.url.is_empty())
            {
                return &info.url;
            }
        }
        &self.url
    }
}

/// 图片的一个缩放档位
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedImageInfo {
    pub url: String,
    pub width: String,
    pub height: String,
    pub format: String,
    pub kind: String,
    /// `origin` / `halfScreen` / `fullScreen` / `thirdScreen` / `fullScreenLandscape`
    pub style: String,
}

/// 视频。播放地址是带 `auth_key` 的 HLS（m3u8），**会过期**。
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedVideo {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover: Option<FeedImage>,
    pub description: String,
    /// `transcoded` 等
    pub status: String,
    pub infos: Vec<FeedVideoInfo>,
    pub is_aigc: bool,
}

impl FeedVideo {
    /// 挑一档播放地址：优先 720P（体积/清晰度折中），其次第一档。
    pub fn preferred_info(&self) -> Option<&FeedVideoInfo> {
        self.infos
            .iter()
            .find(|info| info.resolution.starts_with("720"))
            .or_else(|| self.infos.first())
    }
}

/// 视频的一档清晰度
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedVideoInfo {
    pub url: String,
    /// **毫秒**字符串
    pub duration: String,
    pub width: String,
    pub height: String,
    pub size: String,
    /// `m3u8`
    pub format: String,
    /// `1080P` / `720P` / `480P`
    pub resolution: String,
}

/// 作者
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedUser {
    pub id: String,
    pub nickname: String,
    pub profile: String,
    pub avatar_code: i64,
    pub avatar: String,
    pub background_code: i64,
    pub is_creator: bool,
    pub status: i32,
    pub operation_status: i32,
    pub identity: i32,
    pub kind: i32,
    pub latest_ip_location: String,
    pub moderator_status: i32,
    pub gender: i32,
    pub birthday: String,
    pub hg_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub show_id: Option<String>,
    pub creator_identifiers: Vec<FeedCreatorIdentifier>,
    pub score_info_list: Vec<FeedScoreInfo>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pendant: Option<FeedPendant>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_moderator: Option<bool>,
}

/// 创作者身份标签（COSER、满勤作者…）
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedCreatorIdentifier {
    pub id: i64,
    pub name: String,
    pub description: String,
    pub status: i32,
}

/// 分版区等级/积分
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedScoreInfo {
    pub game_id: i32,
    pub level: i32,
    pub icon_url: String,
    pub dark_mode_icon_url: String,
    pub checked_days: i32,
    pub score: i64,
    pub game_name: String,
    pub level_url: String,
}

/// 头像挂件
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedPendant {
    pub id: i64,
    pub icon_url: String,
    pub title: String,
    pub description: String,
}

/// 话题 / 活动标签
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedTag {
    pub id: i64,
    pub name: String,
    pub description: String,
    pub status: i32,
    pub cover: String,
    pub publish_at_ts: i64,
    pub created_at_ts: i64,
    pub updated_at_ts: i64,
    /// 1=游戏 2=活动 3=SideStory 4=干员 …
    pub kind: i32,
    pub bulletin_status: i32,
    pub is_game_event: bool,
    pub default_view_kind: i32,
}

/// 我（当前账号）对这条内容的操作状态
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedItemRel {
    pub like: bool,
    pub collect: bool,
}

/// 我（当前账号）与作者的关系
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedUserRel {
    pub follow: bool,
    pub fans: bool,
    pub black: bool,
    pub blacked: bool,
    pub blocked: bool,
    pub fans_at_ts: i64,
}

/// 【点赞 / 收藏 / 评论 的计数与细分】
///
/// - `liked` / `collected` / `commented` 都是**字符串**形式的数字。
/// - `liked` **不等于** `attitudes` 求和（实测 19248 vs 19243），两者独立统计；
///   展示以 `liked` 为准。
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedItemRts {
    pub liked: String,
    pub collected: String,
    pub reposted: String,
    pub commented: String,
    pub attitudes: Vec<FeedAttitude>,
}

/// 6 种「态度点赞」的其中一种
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedAttitude {
    /// `default` / `kiss` / `call` / `agree` / `cry` / `shock`
    pub id: String,
    pub count: String,
    pub weight: i32,
}

/// 内容的可见性/评论开关
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedItemConfig {
    #[serde(default = "default_zero_i32")]
    pub item_visibility: i32,
    #[serde(default = "default_zero_i32")]
    pub comment_submission: i32,
}

/// 正文富文本（类 Notion 块结构）
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedDocument {
    pub id: String,
    pub block_ids: Vec<String>,
    pub block_map: std::collections::HashMap<String, FeedBlock>,
    pub author_map: serde_json::Value,
    pub version: String,
}

impl FeedDocument {
    /// 按 `blockIds` 顺序抽出纯文本段落（图片/分隔线没有可提取的文本）。
    ///
    /// 正文的**展示**不能只走这里：`image` 是独立的正文块，
    /// 例如活动帖的「结果公示」三张获奖名单就只在 `image` 块里。
    /// 前端 `documentRuns` 按块顺序保留 `image` / `rule`，不能按 `item.imageList` 重建顺序。
    pub fn plain_text(&self) -> Vec<String> {
        self.block_ids
            .iter()
            .filter_map(|id| self.block_map.get(id))
            .filter(|block| block.kind == "text")
            .map(|block| block.text.as_ref().map(|t| t.plain_text()).unwrap_or_default())
            .filter(|line| !line.trim().is_empty())
            .collect()
    }

    /// 全文拼接成一个字符串（段落间用换行）。
    pub fn to_text(&self) -> String {
        self.plain_text().join("\n")
    }
}

/// 富文本块
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedBlock {
    pub id: String,
    pub parent_id: String,
    pub align: String,
    /// `text` / `image` / `horizontalLine`
    pub kind: String,
    /// 仅 `kind == "text"` 时存在
    pub text: Option<FeedText>,
    /// 仅 `kind == "image"` 时存在（与 `item.imageList` 里的图重复）
    pub image: Option<FeedImage>,
    /// 仅 `kind == "horizontalLine"` 时存在，`kind` 字段是分隔线样式编号
    pub horizontal_line: Option<serde_json::Value>,
}

/// 块内文本
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedText {
    pub inline_elements: Vec<FeedInlineElement>,
    /// `body` / `caption` …
    pub kind: String,
}

impl FeedText {
    /// 块内纯文本。
    ///
    /// 行内 `kind` 一共五种：`text` / `emoji` / `sticker` / `link` / `at`，
    /// 只有 `text` 带 `text.text` 载荷；其余三种图片类元素与链接、@提及
    /// 各自带 `id` + `text`（`text` 就是可直接显示的短文案，如「加油」「干杯」
    /// 或被提及者昵称）。这里全部取出来，否则纯表情评论会变成空串。
    pub fn plain_text(&self) -> String {
        self.inline_elements
            .iter()
            .filter_map(|el| el.display_text())
            .collect::<Vec<_>>()
            .concat()
    }
}

/// 行内元素（加粗/斜体/颜色 + 文本）
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedInlineElement {
    /// 样式键**全部可选** —— 服务端只在非默认值时才下发
    pub bold: bool,
    pub italic: bool,
    pub strike_through: bool,
    pub underline: bool,
    pub color: String,
    /// `text` / `emoji` / `sticker` / `link` / `at`
    pub kind: String,
    /// 仅 `kind == "text"` 时存在
    pub text: Option<FeedInlineText>,
    /// 仅 `kind == "link"` 时存在
    pub link: Option<FeedInlineLink>,
    /// 仅 `kind == "emoji"` 时存在
    pub emoji: Option<FeedInlineText>,
    /// 仅 `kind == "sticker"` 时存在
    pub sticker: Option<FeedInlineText>,
    /// 仅 `kind == "at"` 时存在
    pub at: Option<FeedInlineText>,
}

impl FeedInlineElement {
    /// 该元素可直接显示的文案（`link` / `emoji` / `sticker` / `at` 都有 `text`）。
    pub fn display_text(&self) -> Option<&str> {
        let payload = match self.kind.as_str() {
            "emoji" => self.emoji.as_ref(),
            "sticker" => self.sticker.as_ref(),
            // 链接的 `text` 是裸字符串，不是 `{ "text": … }`
            "link" => {
                return self
                    .link
                    .as_ref()
                    .map(|l| l.text.as_str())
                    .filter(|t| !t.is_empty())
            }
            "at" => self.at.as_ref(),
            _ => self.text.as_ref(),
        };
        payload.map(|t| t.text.as_str()).filter(|t| !t.is_empty())
    }
}

/// 链接载荷（`kind == "link"`）：目标是 `https://…` 或 `skland://…`
///
/// ⚠️ `text` 是**裸字符串**，与 `emoji` / `sticker` / `at` 的 `{ "text": … }`
/// 不同：`{"bold":true,"kind":"link","link":{"link":"skland://tag?id=1653","text":"#蘑菇清点大作战"}}`
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedInlineLink {
    pub link: String,
    pub text: String,
}

/// 行内元素的载荷：可显示文案 + 可选的资源 id。
///
/// ⚠️ `id` **不能**省掉。`emoji` / `sticker` / `at` 的载荷形状是
/// `{"id":"skland_emoji__Wow_anger","text":"红温"}`，早期这里只声明了 `text`，
/// serde 把 `id` 静默丢掉，前端 `FeedInlineElement.emoji.id` 于是永远是
/// `undefined` —— `assetId` 缺失使 `useStickerImage` 一路返回空串，正文和评论里
/// 的表情**全部**退化成文字胶囊（「点赞」「爱你」），而贴纸清单接口本身是好的。
/// 排查时容易被「清单能拉到、id 能命中」误导，实际是**根本没传到前端**。
///
/// `link` 用的是另一个结构（`FeedInlineLink`，`text` 是裸字符串而不是对象）。
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedInlineText {
    /// 贴纸清单里的资源 id（`emoji` / `sticker`）；`at` 的载荷里是用户 id。
    ///
    /// 用 `String` 而不是 `Option<String>`：前端 `FeedInlineAsset.id` 声明的是
    /// 非空 `string`，`Option` 缺省时会序列化成 `null`，正好破坏那个契约。
    /// 缺失时给空串，前端 `useStickerImage("")` 会直接退化回文字胶囊。
    pub id: String,
    pub text: String,
}

// ---------------------------------------------------------------------------
// 详情
// ---------------------------------------------------------------------------

/// `GET /api/v2/item` 的 `data` —— 与列表项几乎一致，多出 `document` 与 `hotComment`
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedItemDetail {
    pub item: FeedItem,
    pub user: FeedUser,
    pub tags: Vec<FeedTag>,
    pub item_rel: FeedItemRel,
    pub user_rel: FeedUserRel,
    pub item_rts: FeedItemRts,
    pub item_config: FeedItemConfig,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hot_comment: Option<FeedCommentEntry>,
}

impl FeedItemDetail {
    /// 正文纯文本（段落数组）。列表页为空时返回空数组。
    pub fn plain_text(&self) -> Vec<String> {
        self.item
            .document
            .as_ref()
            .map(|doc| doc.plain_text())
            .unwrap_or_default()
    }
}

// ---------------------------------------------------------------------------
// 评论
// ---------------------------------------------------------------------------

/// `GET /api/v2/comment/list-by-item` 的 `data`
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedCommentPage {
    pub list: Vec<FeedCommentEntry>,
    pub page_token: String,
    pub page_size: i32,
    pub has_more: bool,
    /// 评论总数（仅评论列表有）
    pub total: i32,
}

/// 评论列表里的一条
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedCommentEntry {
    pub comment: FeedComment,
    pub user: FeedUser,
    pub comment_rts: FeedCommentRts,
    pub comment_relation: FeedCommentRelation,
    pub user_relation: FeedUserRel,
    pub related_item_state: FeedRelatedItemState,
    pub related_item_user_state: FeedRelatedItemUserState,
    /// 楼中楼（抓包里全为空，未验证）
    pub sub_comments: Vec<FeedCommentEntry>,
}

impl FeedCommentEntry {
    /// 回复预览已放在 `subComments` 里；否则标了 `commentRts.commented > 0` 的楼
    /// 只是折叠了回复，客户端要能显式展开。真正的展开请求/游标不在这份响应里。
    pub fn has_thread(&self) -> bool {
        !self.sub_comments.is_empty() || self.comment_rts.commented != "0"
    }
}

// ---------------------------------------------------------------------------
// 楼中楼（网页版回包）
// ---------------------------------------------------------------------------

/// 网页版评论回包的**单条**：`{ meta, subMetas }`。
///
/// 与 App 的 `FeedCommentEntry`（平铺 `comment` / `user` / `commentRts`）**不是**
/// 同一形状：网页版把评论本体、作者、计数收在 `meta` 下，把楼中楼放在
/// `subMetas`。正文用旧版 `format` + `textSlice` 表达（不是 `document`）。
///
/// 这里**原样保留** `meta` 与 `subMetas`（`serde_json::Value`），解析交给前端
/// （`types/feed.ts` 的 `commentEntries` / `commentDocument`）—— 前端已经有一套
/// 处理两种信封的代码，后端再复制一份只会带来两套口径。
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedReplyEntry {
    /// 评论本体 + 作者 + 计数（网页版形状）
    pub meta: serde_json::Value,
    /// 该回复下的子回复
    pub sub_metas: Vec<serde_json::Value>,
}

/// `GET /web/v1/comment/list-by-topic`（`parentKind=comment`）的 `data`
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedReplyPage {
    pub list: Vec<FeedReplyEntry>,
    pub page_token: String,
    pub page_size: i32,
    pub has_more: bool,
    /// 置顶评论（`header.commentPinned`），实测该帖为空对象
    #[serde(default)]
    pub header: serde_json::Value,
}

/// 评论主体
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedComment {
    pub id: String,
    pub user_id: String,
    pub level: i32,
    pub item_id: String,
    pub item_user_id: String,
    pub parent_id: String,
    pub parent_user_id: String,
    pub reply_to_sub_comment_id: String,
    pub reply_to_sub_comment_user_id: String,
    pub document: FeedDocument,
    pub caption: Vec<serde_json::Value>,
    pub images: Vec<FeedImage>,
    pub status: i32,
    pub operation_status: i32,
    pub audit_status: i32,
    pub sort_weight: i32,
    /// 秒级时间戳（**字符串**）
    pub created_at_ts: String,
    pub first_ip: String,
    pub first_ip_location: String,
    pub first_locale: String,
}

impl FeedComment {
    /// 评论正文纯文本
    pub fn text(&self) -> String {
        self.document.to_text()
    }
}

/// 评论的互动计数
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedCommentRts {
    pub liked: String,
    pub commented: String,
}

/// 我对评论的操作状态
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedCommentRelation {
    pub like: bool,
    pub collect: bool,
}

/// 是否首楼/置顶
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedRelatedItemState {
    pub first: bool,
    pub pinned: bool,
}

/// 我对该评论所属内容的状态
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedRelatedItemUserState {
    pub like: bool,
}

// ---------------------------------------------------------------------------
// 首页 Tab / 游戏
// ---------------------------------------------------------------------------

/// `GET /api/v1/game` 的 `data`（首页 Tab + 游戏列表）
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedGameList {
    pub list: Vec<FeedGameEntry>,
    pub home_tabs: Vec<FeedHomeTab>,
}

/// 游戏列表项
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedGameEntry {
    pub game: FeedGame,
}

/// 游戏基础信息（App `/api/v1/game` 与 Web `/web/v1/game` 共用）
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedGame {
    pub game_id: i32,
    pub name: String,
    pub icon_url: String,
    pub background_url: String,
    pub description: String,
    /// Web 版专有：顶部 Tab 图标（未选中 / 选中）
    pub tab_icon_nor: crate::models::feed_web::FeedWebImage,
    pub tab_icon_sel: crate::models::feed_web::FeedWebImage,
    /// Web 版专有：PC 侧栏 / 版区头图与背景
    pub pc_icon_url: String,
    pub pc_background_url: String,
    pub pc_underlying_graph_url: String,
    pub background_style: i32,
    pub underlying_graph: crate::models::feed_web::FeedWebImage,
}

/// 首页 Tab（关注 / 推荐 / 版区）
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedHomeTab {
    pub name: String,
    /// `FOLLOW` / `RECOMMEND` / `GAME`
    pub kind: String,
}

// ---------------------------------------------------------------------------
// 关注列表 `GET /api/v1/relation/list?kind=<n>&userId=<uid>`
// ---------------------------------------------------------------------------

/// `GET /api/v1/relation/list` 的 `data`。
///
/// 与 `FeedPage` 同构（`list` / `pageToken` / `pageSize` / `hasMore`），
/// 只是 `list` 里装的是**用户**而不是内容，所以另立一套模型。
///
/// ⚠️ `pageToken` 是 base64 字符串（实测 `MTI0NzE2MDE=`），**原样回传**。
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedRelationPage {
    pub list: Vec<FeedRelationEntry>,
    /// 下一页游标（base64 字符串），原样回传即可。空串表示没有下一页。
    pub page_token: String,
    pub page_size: i32,
    pub has_more: bool,
}

/// 关系列表里的一项（一个用户）。
///
/// 实测结构：`{ user, relation, userRts, im }`。
/// - `user`：与内容列表里的 `user` **完全同构**（`FeedUser`），可以直接复用。
/// - `relation`：**我**与该用户的关系（`follow` = 我关注了他）。
/// - `userRts`：该用户自己的计数，⚠️ **只有 `follow` / `fans` 两个键**，
///   与 `user/center` 的 `userRts`（7 个键）不是同一个结构。
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedRelationEntry {
    pub user: FeedUser,
    /// 我（当前账号）与该用户的关系
    pub relation: FeedUserRel,
    /// 该用户的关注数 / 粉丝数（**字符串**数字）
    pub user_rts: FeedRelationUserRts,
    /// IM 通道信息（`imUid`）；本应用不用，仅保留原样以便将来做私信。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub im: Option<FeedRelationIm>,
}

/// 关系列表里的用户计数。
///
/// ⚠️ 与 `FeedUserRts` **不是同一个结构**：这里只有 `follow` / `fans`
/// 两个键，且是字符串数字。直接套 `FeedUserRts` 会静默拿到 0。
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedRelationUserRts {
    /// 该用户关注的人的数量
    pub follow: String,
    /// 该用户的粉丝数
    pub fans: String,
}

/// IM 通道信息。
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedRelationIm {
    /// IM 通道的用户 id（**不是**社区用户 id）
    pub im_uid: String,
    pub no_reminder: bool,
}

// ---------------------------------------------------------------------------
// 作者主页 `GET /api/v1/user/center?uid=<uid>`
// ---------------------------------------------------------------------------

/// `GET /api/v1/user/center` 的 `data`（抓包 seq 162/175 实测）
///
/// ⚠️ 真正的用户数据嵌在 **`data.userInfo`** 里，而不是 `data` 本身 ——
/// 抓包结构是 `data.userInfo.user` / `data.userInfo.userRts` / `data.userInfo.relation`。
///
/// 刻意**只建模用得到的字段**：原始响应里还有 `gameplatList` / `gameCardList` /
/// `privacy` / `userSanctionList` / `im` / `entries` 等一大堆与本应用无关的
/// 内容，全部建模只会让模型跟着服务端一起腐化，所以整体 `#[serde(default)]`
/// 忽略未知字段。
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedUserCenter {
    pub user_info: FeedUserInfoBlock,
}

/// `userInfo` 这一层
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedUserInfoBlock {
    /// 作者本人（昵称 / 头像 / 简介 / 等级 / 创作者标签）
    pub user: FeedUser,
    /// 作者的社区计数（获赞 / 收藏 / 评论 / 关注 / 粉丝）
    pub user_rts: FeedUserRts,
    /// 我（当前账号）与该作者的关系
    pub relation: FeedUserRel,
    /// 主页背景图（可能为空）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub background: Option<FeedBackground>,
    /// 分享链接（含 `imUid` 形式的分享地址）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub share: Option<FeedShare>,
}

/// 作者的社区计数。
///
/// ⚠️ 全部是**字符串**形式的数字（`"fans": "16389"`），且字段名与内容的
/// `itemRts` 不同（这里是 `collect` / `comment`，内容那边是
/// `collected` / `commented`），不要混用。
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedUserRts {
    pub liked: String,
    pub collect: String,
    pub comment: String,
    pub follow: String,
    pub fans: String,
    pub black: String,
    /// 发布数。服务端字段名就是 `pub`（Rust 关键字，所以这里改名 + 显式映射）
    #[serde(rename = "pub")]
    pub pub_count: String,
}

/// 主页背景图
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedBackground {
    pub id: i64,
    pub url: String,
    pub resource_kind: i32,
}

/// 分享信息
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedShare {
    pub link: String,
}

// ---------------------------------------------------------------------------
// 搜索
// ---------------------------------------------------------------------------

/// `GET /api/v1/search/hot?gameId=<id>` 的一项热词（抓包 seq 196）
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedHotKeyword {
    pub keyword: String,
    /// 1 = 普通热词，2 = 活动/专题（官方客户端用不同底色区分）
    pub icon: i32,
}

/// `GET /api/v1/search/suggestion?keyword=<kw>` 的 `data`（抓包 seq 202/203）
///
/// 联想词只有裸列表，没有对象包装。
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedSearchSuggestion {
    pub list: Vec<String>,
}

/// `GET /api/v2/search/item` 的 `data`（抓包 seq 204/215）
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedSearchPage {
    pub list: Vec<FeedEntry>,
    pub page_token: String,
    pub page_size: i32,
    pub has_more: bool,
    /// 顶部聚合区（话题 / 用户 / 角色…）。抓包里除 `tagList` 外都是空数组，
    /// 所以这里保留原始 JSON，前端按需取用。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub head: Option<serde_json::Value>,
}

// ---------------------------------------------------------------------------
// 消息中心 `GET /api/v1/unread/count`、`GET /api/v1/unread/latest`
// （抓包 `F:\catch2` seq 183/277/289/292/303/304/308/309/321/322/323/324）
// ---------------------------------------------------------------------------

/// 只关心「有没有更多」的分组（系统消息 / 通知 / 创作消息 / 收益…）。
///
/// 这些分组在 `count` 接口里只有一个 `hasMore`（表示「除总数外还有新消息」），
/// 真正的明细要按分组单独拉列表，那一层没有抓包，所以只保留这个布尔。
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedUnreadBucket {
    pub has_more: bool,
    /// 最新一条消息（**只有** `unread/latest` 有；`unread/count` 里没有）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub latest_message: Option<FeedUnreadMessage>,
}

/// 「赞与收藏」提醒的三个计数（`reminderUnreadCount`）。
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedReminderUnreadCount {
    #[serde(deserialize_with = "de_string_or_number")]
    pub liked: String,
    #[serde(deserialize_with = "de_string_or_number")]
    pub collected: String,
    #[serde(deserialize_with = "de_string_or_number")]
    pub replied: String,
}

/// 新粉丝数（`relationUnreadCount`）。
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedRelationUnreadCount {
    #[serde(deserialize_with = "de_string_or_number")]
    pub fans: String,
}

/// 收到的 @ 数（`atUnreadCount`）。
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedAtUnreadCount {
    #[serde(deserialize_with = "de_string_or_number")]
    pub at: String,
}

/// `GET /api/v1/unread/count` 与 `GET /api/v1/unread/latest` 的 `data`。
///
/// 两个接口结构**完全一致**，区别只在 `latest` 的每个分组都带
/// `latestMessage` 明细（`count` 里该字段缺失）。
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedUnreadCount {
    /// 赞 / 收藏 / 回复
    pub reminder_unread_count: FeedReminderUnreadCount,
    /// 系统消息
    pub system_message_unread_count: FeedUnreadBucket,
    /// 通知
    pub notification_unread_count: FeedUnreadBucket,
    /// 创作消息
    pub creator_message_count: FeedUnreadBucket,
    /// 新粉丝
    pub relation_unread_count: FeedRelationUnreadCount,
    /// @我的
    pub at_unread_count: FeedAtUnreadCount,
    /// 收益消息
    pub income_message_unread_count: FeedUnreadBucket,
    /// 活动通知
    pub notification_activity_unread_count: FeedUnreadBucket,
    /// 资讯中心通知
    pub notification_news_center_unread_count: FeedUnreadBucket,
    /// 未读总数（字符串数字）
    #[serde(deserialize_with = "de_string_or_number")]
    pub total: String,
}

impl FeedUnreadCount {
    /// 未读总数（解析失败按 0）。
    pub fn total_count(&self) -> i64 {
        self.total.trim().parse::<i64>().unwrap_or(0)
    }
}

/// 通知中心的一条消息（`latestMessage` / `notification`）。
///
/// ⚠️ 类型不统一：`cover.width/height/size` 与 `startAtTs` / `createdAtTs`
/// 是**数字**，而 `activityStartAtTs` / `activityEndAtTs` 是**字符串**，
/// `kind` 更是「数字 1」或「字符串 `"activity"` / `"newsCenter"`」二选一。
/// 所以数值字段统一用 [`de_string_or_number`] 收敛成 `String`，`kind` 保留原始
/// JSON 由前端判型（见 `kind_label()`）。
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedUnreadMessage {
    pub id: String,
    /// 消息类型：数字（系统消息）或字符串（`activity` / `newsCenter`）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<serde_json::Value>,
    pub recipient_kind: i32,
    pub recipient_ids: Vec<String>,
    pub assistant_id: String,
    pub title: String,
    pub content: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover: Option<FeedNotificationCover>,
    pub button_name: String,
    pub button_link: String,
    /// `skland://` 深链（活动/资讯用）
    pub link: String,
    pub timing_status: i32,
    pub relevant_object_id: String,
    pub relevant_object_type: i32,
    pub appeal: i32,
    #[serde(deserialize_with = "de_string_or_number")]
    pub start_at_ts: String,
    #[serde(deserialize_with = "de_string_or_number")]
    pub created_at_ts: String,
    #[serde(deserialize_with = "de_string_or_number")]
    pub updated_at_ts: String,
    pub recipient_url: String,
    pub game_id: i32,
    /// 活动开始/结束（字符串时间戳，非活动消息是 `"0"`）
    #[serde(deserialize_with = "de_string_or_number")]
    pub activity_start_at_ts: String,
    #[serde(deserialize_with = "de_string_or_number")]
    pub activity_end_at_ts: String,
    /// 1=未开始 2=进行中 3=已结束
    pub activity_timing_status: i32,
}

impl FeedUnreadMessage {
    /// 把 `kind` 归一化成字符串：数字 → `"1"`，字符串原样。
    pub fn kind_label(&self) -> String {
        match &self.kind {
            Some(serde_json::Value::String(text)) => text.clone(),
            Some(serde_json::Value::Number(number)) => number.to_string(),
            _ => String::new(),
        }
    }
}

/// 通知封面。
///
/// 与内容封面 [`FeedImage`] **不是同一个结构**：这里没有 `infos` / `kind` /
/// `isAIGC`，宽高与字节数是数字，活动封面还多带 `link` / 时间窗字段。
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedNotificationCover {
    pub url: String,
    #[serde(deserialize_with = "de_string_or_number")]
    pub width: String,
    #[serde(deserialize_with = "de_string_or_number")]
    pub height: String,
    #[serde(deserialize_with = "de_string_or_number")]
    pub size: String,
    pub format: String,
    /// 以下字段只有**活动**封面才有
    pub link: String,
    #[serde(deserialize_with = "de_string_or_number")]
    pub start_at_ts: String,
    pub timing_status: i32,
    pub kind: String,
    pub game_id: i32,
    #[serde(deserialize_with = "de_string_or_number")]
    pub activity_start_at_ts: String,
    #[serde(deserialize_with = "de_string_or_number")]
    pub activity_end_at_ts: String,
    pub activity_timing_status: i32,
    #[serde(deserialize_with = "de_string_or_number")]
    pub created_at_ts: String,
    #[serde(deserialize_with = "de_string_or_number")]
    pub updated_at_ts: String,
}

// ---------------------------------------------------------------------------
// 活动中心 `GET /api/v1/notification/activity/list`（抓包 seq 311/315/318/319）
// ---------------------------------------------------------------------------

/// 活动列表项：一条通知 + 发布它的「机器人」账号。
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedNotificationActivity {
    pub notification: FeedUnreadMessage,
    pub assistant: FeedAssistant,
}

/// 发布通知的运营/机器人账号（`assistant`）。
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedAssistant {
    pub id: String,
    pub nickname: String,
    pub profile: String,
    pub avatar_url: String,
    /// 官方账号是 `"0"`
    pub user_id: String,
}

/// `GET /api/v1/notification/activity/list` 的 `data`。
///
/// ⚠️ `pageToken` 是 base64 的 JSON
/// （`eyJzdGF0dXMiOjMsInN0YXJ0QXRUcyI6…`），**原样回传**即可，不要解析。
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedNotificationActivityPage {
    pub list: Vec<FeedNotificationActivity>,
    pub page_token: String,
    pub page_size: i32,
    pub has_more: bool,
}

// ---------------------------------------------------------------------------
// 合集（Volume）
// `GET /api/v2/item/volume/list`、`/info`、`/items`
// （抓包 seq 246/260/265/266/302）
// ---------------------------------------------------------------------------

/// 合集内条目的引用（`volume.items[]`，只有 id 与加入时间）。
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedVolumeItemRef {
    pub item_id: String,
    #[serde(deserialize_with = "de_string_or_number")]
    pub created_at: String,
}

/// 合集的历史版本快照（`volume.Snapshots[]`）。
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedVolumeSnapshot {
    pub title: String,
    pub content: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover: Option<FeedVolumeCover>,
    pub avg_hue: String,
    pub version: i32,
    #[serde(deserialize_with = "de_string_or_number")]
    pub created_at_ts: String,
    pub ip_location: String,
}

/// 合集封面。
///
/// ⚠️ 与 [`FeedImage`] 不同：**没有** `size` / `format` / `infos`，且
/// `width` / `height` 是**数字**。
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedVolumeCover {
    pub id: String,
    pub url: String,
    #[serde(deserialize_with = "de_string_or_number")]
    pub width: String,
    #[serde(deserialize_with = "de_string_or_number")]
    pub height: String,
}

/// 合集主体。
///
/// ⚠️ 字段名 `Snapshots` 是**大写 S**（服务端历史遗留），serde 的
/// `rename_all = "camelCase"` 会生成 `snapshots`，匹配不上 → 必须显式
/// `rename`，并保留 `snapshots` 作为 `alias` 兼容将来可能的修正。
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedVolume {
    pub id: String,
    pub title: String,
    pub content: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover: Option<FeedVolumeCover>,
    /// 封面主色调（`#a08eb7`），用于没有封面时铺底色
    pub avg_hue: String,
    pub audit_status: i32,
    pub status: i32,
    #[serde(deserialize_with = "de_string_or_number")]
    pub created_at_ts: String,
    #[serde(deserialize_with = "de_string_or_number")]
    pub updated_at_ts: String,
    pub user_id: String,
    /// 合集内的条目（只有 id + 加入时间，内容要另外拉）
    pub items: Vec<FeedVolumeItemRef>,
    pub operation_status: i32,
    #[serde(
        rename = "Snapshots",
        alias = "snapshots",
        skip_serializing_if = "Vec::is_empty",
        default
    )]
    pub snapshots: Vec<FeedVolumeSnapshot>,
    pub version: i32,
    pub edit_version: i32,
}

/// 合集的互动计数（`volumeRts`）。
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedVolumeRts {
    #[serde(deserialize_with = "de_string_or_number")]
    pub collected: String,
    #[serde(deserialize_with = "de_string_or_number")]
    pub viewed: String,
    #[serde(deserialize_with = "de_string_or_number")]
    pub item_number: String,
}

/// 我与合集的关系（`volumeRel`）。
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedVolumeRel {
    pub collect: bool,
}

/// 合集列表里的一项。
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedVolumeEntry {
    pub volume: FeedVolume,
    pub user: FeedUser,
    pub volume_rts: FeedVolumeRts,
    pub volume_rel: FeedVolumeRel,
    /// 置顶/预览条目（抓包里是空数组，所以保留原始 JSON）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub top_items: Option<serde_json::Value>,
}

/// `GET /api/v2/item/volume/list` 的 `data`。
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedVolumePage {
    pub list: Vec<FeedVolumeEntry>,
    pub page_token: String,
    pub page_size: i32,
    pub has_more: bool,
}

/// `GET /api/v2/item/volume/info` 的 `data` —— 单个合集 + 作者 + 计数。
///
/// 与列表项同构，但不带 `topItems`（所以这里**不**复用
/// [`FeedVolumeEntry`]，避免多一个永远为空的字段）。
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedVolumeDetail {
    pub volume: FeedVolume,
    pub user: FeedUser,
    pub volume_rts: FeedVolumeRts,
    pub volume_rel: FeedVolumeRel,
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 回归：真实抓包（seq 234）里 `liked` / `createdAtTs` / 图片宽高都是**字符串**，
    /// `gameId` / `cateId` / `viewKind` 是**数字**。这里用一份裁剪过的真实样本钉住类型。
    #[test]
    fn feed_entry_parses_real_capture_shape() {
        let raw = r#"{
            "item": {
                "id": "6539889", "userId": "375344", "gameId": 1, "cateId": 32,
                "viewKind": 2, "origin": 1, "repost": 1, "source": "",
                "title": "包臀裙好显小肚子",
                "cover": {
                    "id": "6b1279957d601508626f3e7d",
                    "url": "https://bbs.hycdn.cn/…orig.webp",
                    "width": "4000", "height": "6000", "size": "637232",
                    "format": "webp", "kind": "static", "description": "",
                    "infos": [
                        {"url": "https://bbs.hycdn.cn/…orig.webp", "width": "4000", "height": "6000", "format": "webp", "kind": "", "style": "origin"},
                        {"url": "https://bbs.hycdn.cn/…third.webp", "width": "386", "height": "580", "format": "webp", "kind": "", "style": "thirdScreen"}
                    ],
                    "isAIGC": false
                },
                "imageList": [], "videoList": [], "caption": [], "tagIds": [474],
                "status": 1, "operationStatus": 70, "auditStatus": 2, "modifiable": 1,
                "createdAtTs": "1796378027", "updatedAtTs": "1796482096",
                "latestReplyAtTs": "1796482094", "firstIpLocation": "中国",
                "latestIpLocation": "中国", "moderatorRecommend": 1,
                "downloadEnable": 1, "publishedAtTs": "1796378027",
                "prePublishOn": false, "thumbnail": "https://bbs.hycdn.cn/…thumb.webp",
                "isAIGCStatementOn": false, "contentCategoryId": 0
            },
            "user": {"id": "375344", "nickname": "粉粉", "profile": "…", "avatar": "https://…", "isCreator": true},
            "tags": [{"id": 1646, "name": "星星不愿入睡", "kind": 3}],
            "itemRel": {"like": false, "collect": false},
            "userRel": {"follow": false, "fans": false, "black": false, "blacked": false, "blocked": false, "fansAtTs": 0},
            "itemRts": {
                "liked": "19248", "collected": "665", "reposted": "0", "commented": "131",
                "attitudes": [{"id": "default", "count": "19232", "weight": 6}]
            },
            "itemConfig": {"itemVisibility": 2, "commentSubmission": 2}
        }"#;

        let entry: FeedEntry = serde_json::from_str(raw).expect("parse FeedEntry");

        assert_eq!(entry.item.id, "6539889");
        assert_eq!(entry.item.game_id, 1, "gameId 必须是数字");
        assert_eq!(entry.item.cate_id, 32);
        assert_eq!(entry.item.view_kind, 2);
        assert_eq!(entry.item.created_at_ts, "1796378027", "时间戳是字符串");
        assert_eq!(entry.item_rts.liked, "19248", "点赞数是字符串");
        assert_eq!(entry.item_rts.commented, "131");
        assert_eq!(entry.item_rts.attitudes.len(), 1);
        assert_eq!(entry.item_rts.attitudes[0].id, "default");
        assert!(!entry.item_rel.like);
        assert_eq!(entry.user.nickname, "粉粉");
        assert_eq!(entry.tags[0].id, 1646);

        // 缩略图应挑 thirdScreen，而不是 4000×6000 原图
        let cover = entry.item.cover.as_ref().expect("cover");
        assert_eq!(cover.width, "4000", "图片宽高是字符串");
        assert_eq!(cover.thumbnail_url(), "https://bbs.hycdn.cn/…third.webp");
    }

    /// 缺失字段不应导致整条失败（列表里一条坏数据不该白屏）。
    #[test]
    fn feed_entry_tolerates_missing_fields() {
        let entry: FeedEntry = serde_json::from_str(r#"{"item":{"id":"1","title":"t"}}"#)
            .expect("minimal entry should parse");
        assert_eq!(entry.item.id, "1");
        assert_eq!(entry.item.title, "t");
        assert!(entry.item.image_list.is_empty());
        assert!(entry.item_rts.liked.is_empty());
    }

    /// 富文本：按 `blockIds` 顺序抽纯文本。
    #[test]
    fn document_extracts_plain_text_in_block_order() {
        let raw = r#"{
            "id": "2_6PnQy1ttQjvDml6v7xx1",
            "blockIds": ["b1", "b2"],
            "blockMap": {
                "b1": {"id":"b1","kind":"text","text":{"kind":"body","inlineElements":[
                    {"kind":"text","text":{"text":"我看你对着任务简报发愁"}}]}},
                "b2": {"id":"b2","kind":"text","text":{"kind":"body","inlineElements":[
                    {"kind":"text","text":{"text":"就扔了"}}]}}
            }
        }"#;
        let doc: FeedDocument = serde_json::from_str(raw).expect("parse doc");
        assert_eq!(
            doc.plain_text(),
            vec!["我看你对着任务简报发愁".to_string(), "就扔了".to_string()]
        );
        assert_eq!(doc.to_text(), "我看你对着任务简报发愁\n就扔了");
    }

    /// 富文本：表情 / 贴纸 / 链接 / @提及 都要落进纯文本，样式键全缺也要能解析。
    #[test]
    fn document_plain_text_keeps_non_text_inline_kinds() {
        let raw = r##"{
            "blockIds": ["b1", "b2"],
            "blockMap": {
                "b1": {"id":"b1","kind":"text","text":{"kind":"body","inlineElements":[
                    {"kind":"sticker","sticker":{"id":"cls&skd-1__cls&skd-1_13","text":"干杯"}},
                    {"kind":"sticker","sticker":{"id":"cls&skd-1__cls&skd-1_13","text":"干杯"}}]}},
                "b2": {"id":"b2","kind":"text","text":{"kind":"body","inlineElements":[
                    {"bold":true,"kind":"link","link":{"link":"skland://tag?id=1653","text":"#蘑菇清点大作战"}},
                    {"kind":"emoji","emoji":{"id":"skland_emoji__Wupa_call","text":"加油"}},
                    {"kind":"at","at":{"id":"5450726","text":"冥龙之影"}}]}},
                "b3": {"id":"b3","kind":"image","align":"left","image":{"id":"i1","url":"https://x/y.png"}},
                "b4": {"id":"b4","kind":"horizontalLine","horizontalLine":{"kind":"4"}}
            }
        }"##;
        let doc: FeedDocument = serde_json::from_str(raw).expect("parse doc");
        assert_eq!(
            doc.plain_text(),
            vec![
                "干杯干杯".to_string(),
                "#蘑菇清点大作战加油冥龙之影".to_string()
            ]
        );
    }

    /// 表情 / 贴纸的 **`id` 必须活到序列化输出**。
    ///
    /// 回归测试：载荷结构体曾经只有 `text`，serde 把 `id` 静默丢弃，前端拿不到
    /// `assetId`，正文/评论里所有表情都退化成文字胶囊。断言要看**序列化之后的
    /// JSON**，而不是只看 `plain_text()` —— 后者本来就不依赖 `id`，写成那样
    /// 即使字段丢了也照样通过（这正是当初没被测试拦住的原因）。
    #[test]
    fn inline_asset_ids_survive_serialization() {
        let raw = r##"{
            "blockIds": ["b1"],
            "blockMap": {
                "b1": {"id":"b1","kind":"text","text":{"kind":"body","inlineElements":[
                    {"kind":"emoji","emoji":{"id":"skland_emoji__Wow_anger","text":"红温"}},
                    {"kind":"sticker","sticker":{"id":"cls&skd-1__cls&skd-1_13","text":"干杯"}},
                    {"kind":"at","at":{"id":"5450726","text":"冥龙之影"}}]}}
            }
        }"##;
        let doc: FeedDocument = serde_json::from_str(raw).expect("parse doc");
        let json = serde_json::to_value(&doc).expect("serialize doc");
        let elements = &json["blockMap"]["b1"]["text"]["inlineElements"];

        assert_eq!(elements[0]["emoji"]["id"], "skland_emoji__Wow_anger");
        assert_eq!(elements[1]["sticker"]["id"], "cls&skd-1__cls&skd-1_13");
        assert_eq!(elements[2]["at"]["id"], "5450726");
        // 文案不能因为加了 `id` 就丢
        assert_eq!(elements[0]["emoji"]["text"], "红温");
    }

    /// `viewKind=1` 的视频内容：`duration` 是**毫秒字符串**，优先挑 720P。
    #[test]
    fn video_prefers_720p_and_duration_is_ms_string() {
        let raw = r#"{
            "id": "6b10f6e9d95a5761072d6ba5",
            "status": "transcoded",
            "infos": [
                {"url":"…-hd.m3u8","duration":"39513","resolution":"1080P","format":"m3u8"},
                {"url":"…-sd.m3u8","duration":"39513","resolution":"720P","format":"m3u8"}
            ]
        }"#;
        let video: FeedVideo = serde_json::from_str(raw).expect("parse video");
        assert_eq!(video.infos[0].duration, "39513");
        assert_eq!(video.preferred_info().unwrap().resolution, "720P");
    }

    /// 用户主页（抓包 seq 162 裁剪）：`userRts` 的计数全是字符串，
    /// 且发布数在服务端叫 `pub`（Rust 关键字，模型里必须显式改名）。
    #[test]
    fn user_center_parses_capture_shape() {
        let raw = r#"{
            "userInfo": {
                "user": {"id": "1101208", "nickname": "老黄酥糖", "profile": "全平台同名",
                         "avatar": "https://bbs.hycdn.cn/…png", "isCreator": true,
                         "creatorIdentifiers": [{"id": 7, "name": "COSER", "status": 1}],
                         "scoreInfoList": [{"gameId": 1, "level": 8, "gameName": "明日方舟"}]},
                "userRts": {"liked": "238879", "collect": "193", "comment": "118",
                            "follow": "24", "fans": "16389", "black": "0", "pub": "0"},
                "relation": {"follow": true, "fans": false, "black": false,
                             "blacked": false, "blocked": false, "fansAtTs": 0},
                "background": {"id": 3, "url": "https://bbs.hycdn.cn/…png", "resourceKind": 1},
                "share": {"link": "https://www.skland.com/profile?id=3096448150974"}
            },
            "gameplatList": [], "gameCardList": []
        }"#;

        let center: FeedUserCenter = serde_json::from_str(raw).expect("parse user center");
        let info = &center.user_info;
        assert_eq!(info.user.id, "1101208");
        assert_eq!(info.user.nickname, "老黄酥糖");
        assert_eq!(info.user_rts.fans, "16389", "粉丝数是字符串");
        assert_eq!(info.user_rts.pub_count, "0", "服务端字段名是 pub");
        assert!(info.relation.follow, "已关注状态必须读出来");
        assert_eq!(info.background.as_ref().unwrap().id, 3);
        assert!(info.share.as_ref().unwrap().link.contains("profile?id="));
    }

    /// 搜索联想只有裸字符串列表（抓包 seq 202/203）。
    #[test]
    fn search_suggestion_parses_bare_list() {
        let raw = r#"{"list": []}"#;
        let suggestion: FeedSearchSuggestion =
            serde_json::from_str(raw).expect("parse suggestion");
        assert!(suggestion.list.is_empty());

        let raw = r#"{"list": ["卫戍协议", "卫戍协议 攻略"]}"#;
        let suggestion: FeedSearchSuggestion =
            serde_json::from_str(raw).expect("parse suggestion");
        assert_eq!(suggestion.list.len(), 2);
        assert_eq!(suggestion.list[0], "卫戍协议");
    }

    /// 作者作品列表的条目**额外**带 `game` / `cate`（抓包 seq 164）；
    /// 搜索结果的条目没有这两个字段 —— 同一个 `FeedEntry` 必须两边都能解。
    #[test]
    fn entry_parses_optional_game_and_cate_refs() {
        let with_refs: FeedEntry = serde_json::from_str(
            r#"{"item":{"id":"6548180","viewKind":1},
                "game":{"gameId":3,"name":"明日方舟：终末地"},
                "cate":{"id":33,"name":"明日方舟：终末地"}}"#,
        )
        .expect("parse entry with refs");
        assert_eq!(with_refs.game.as_ref().unwrap().game_id, 3);
        assert_eq!(with_refs.cate.as_ref().unwrap().id, 33);

        let without: FeedEntry =
            serde_json::from_str(r#"{"item":{"id":"6476171"}}"#).expect("parse entry");
        assert!(without.game.is_none());
        assert!(without.cate.is_none());
    }

    /// 搜索结果的**整页**形状（`F:\catch1` seq 204 的真实响应，已裁剪）：
    /// `data` 比推荐流多一个 `head` 聚合区，条目本身仍与 `FeedEntry` 同构。
    ///
    /// 之所以要单独钉一次：`search/item` 的 `pageSize` 只接受 10，而它的错误
    /// 又和签到共用 `10001` —— 一旦解析或参数出错，排查成本极高。
    #[test]
    fn search_page_parses_real_capture_shape() {
        let raw = r#"{
            "list": [{
                "item": {
                    "id": "6476171", "userId": "4784075",
                    "gameId": 1, "cateId": 2, "viewKind": 3,
                    "title": "卫戍协议七宗罪",
                    "createdAtTs": "1794387478",
                    "imageList": [], "videoList": []
                },
                "user": {"id": "4784075", "nickname": "金鱼摇一摇"},
                "tags": [],
                "itemRel": {"like": false, "collect": false},
                "userRel": {"follow": false},
                "itemRts": {"liked": "896", "collected": "142", "commented": "12"},
                "itemConfig": {"itemVisibility": 0, "commentSubmission": 0}
            }],
            "pageToken": "2", "pageSize": 10, "hasMore": true,
            "head": {
                "headlineList": [], "bannerList": [],
                "tagList": [{"tag": {"id": 1}}],
                "userList": [], "characterList": [], "activityList": []
            }
        }"#;
        let page: FeedSearchPage = serde_json::from_str(raw).expect("parse search page");
        assert_eq!(page.list.len(), 1);
        assert_eq!(page.list[0].item.id, "6476171");
        assert_eq!(page.list[0].item.view_kind, 3);
        assert_eq!(page.list[0].item.title, "卫戍协议七宗罪");
        // 搜索的游标是小整数串，翻页原样回传
        assert_eq!(page.page_token, "2");
        assert!(page.has_more);
        // `head` 保留为原始 JSON，前端按需取
        let head = page.head.as_ref().expect("head must be kept");
        assert!(head.get("tagList").is_some());
    }
}
