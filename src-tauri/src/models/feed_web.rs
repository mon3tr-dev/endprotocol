//! 网页版 Feed 的扩展数据模型（版区、话题、搜索聚合、创作与互动设置）。
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedWebImage {
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub dark_mode_url: String,
    #[serde(default, deserialize_with = "de_string_or_number")]
    pub width: String,
    #[serde(default, deserialize_with = "de_string_or_number")]
    pub height: String,
    #[serde(default, deserialize_with = "de_string_or_number")]
    pub size: String,
    #[serde(default)]
    pub format: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedGameCate {
    pub id: i64,
    #[serde(default)]
    pub game_id: i64,
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub kind: i32,
    pub default_sort_type: i32,
    pub allowed_view_kinds: Vec<i32>,
    pub content_categories: Vec<FeedContentCategory>,
    #[serde(default)]
    pub name_icon: FeedWebImage,
    #[serde(default)]
    pub icon: FeedWebImage,
    #[serde(default)]
    pub mono_icon: FeedWebImage,
    /// 官方接口用 `0` / `1` 数字表示开关（不是 bool），统一归一成 bool。
    #[serde(default, deserialize_with = "de_flag")]
    pub banner_on_off: bool,
    #[serde(default, deserialize_with = "de_flag")]
    pub headline_on_off: bool,
    #[serde(default, deserialize_with = "de_flag")]
    pub billboard_on_off: bool,
}
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedContentCategory {
    pub id: i32,
    pub name: String,
    #[serde(default)]
    pub icon: FeedWebImage,
}
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedWebGame {
    #[serde(default)] pub cates: Vec<FeedGameCate>,
    #[serde(default)] pub tag: Value,
    #[serde(default)] pub quickaccesses: Value,
}
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedWebGameEntry { pub game: crate::models::feed::FeedGame, #[serde(default)] pub cates: Vec<FeedGameCate>, #[serde(default)] pub tag: Value, #[serde(default)] pub quickaccesses: Value }
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedBoardResponse {
    pub list: Vec<FeedWebGameEntry>,
    #[serde(default)]
    pub home_tabs: Vec<crate::models::feed::FeedHomeTab>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedBulletinContent { pub title: String, #[serde(default)] pub cover: Option<Value>, #[serde(default)] pub app_cover: Option<Value>, #[serde(default)] pub background_color: String, #[serde(default)] pub background_image: Option<Value>, #[serde(default)] pub i18n_title: Value }
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedBulletin { pub id: String, #[serde(default)] pub kind: i32, #[serde(default)] pub subkind: i32, #[serde(default)] pub rank: i32, #[serde(default)] pub game_id: i32, #[serde(default)] pub cate_id: i32, pub link: String, #[serde(default, deserialize_with = "de_string_or_number")] pub created_at_ts: String, #[serde(default, deserialize_with = "de_string_or_number")] pub updated_at_ts: String, #[serde(default)] pub content: FeedBulletinContent }
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedBulletinResponse { pub list: Vec<FeedBulletin> }

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedLiveNav { #[serde(default)] pub visible: bool, #[serde(default)] pub live_id: String, #[serde(default)] pub name: String, #[serde(default)] pub icon: String, #[serde(default, deserialize_with = "de_string_or_number")] pub start_remain_sec: String, #[serde(default, deserialize_with = "de_string_or_number")] pub end_remain_sec: String }

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedAttitudeConfig { pub id: String, pub name: String, #[serde(default, rename = "static")] pub static_icon: String, #[serde(default)] pub dynamic: Vec<String>, #[serde(default)] pub default: bool, #[serde(default)] pub duration: i64, #[serde(default)] pub weight: i32 }
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedAttitudeConfigResponse { pub attitudes: Vec<FeedAttitudeConfig> }

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedTagRts { #[serde(default, deserialize_with = "de_string_or_number")] pub discussion_num: String, #[serde(default, deserialize_with = "de_string_or_number")] pub publish_num: String, #[serde(default, deserialize_with = "de_string_or_number")] pub view_num: String, #[serde(default, deserialize_with = "de_string_or_number")] pub new_item_num: String }
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedTagDetail { pub tag: crate::models::feed::FeedTag, #[serde(default)] pub tag_rts: FeedTagRts, #[serde(default)] pub relation: crate::models::feed::FeedUserRel, #[serde(default)] pub tag_game_cate_relation: Value, #[serde(default)] pub bulletins: Option<FeedBulletin>, #[serde(default)] pub reward: Value }
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedTagEntry { pub tag: crate::models::feed::FeedTag, #[serde(default)] pub tag_rts: FeedTagRts, #[serde(default)] pub relation: crate::models::feed::FeedUserRel, #[serde(default)] pub tag_game_cate_relation: Value, #[serde(default)] pub bulletins: Option<FeedBulletin>, #[serde(default)] pub reward: Value }
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedTagPage { pub list: Vec<crate::models::feed::FeedEntry>, #[serde(default)] pub page_token: String, #[serde(default)] pub page_size: i32, #[serde(default)] pub has_more: bool, #[serde(default)] pub tag: Option<crate::models::feed::FeedTag> }

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedWebCommentEntry { #[serde(default)] pub meta: Value, #[serde(default)] pub sub_metas: Vec<Value> }
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedWebCommentPage { pub list: Vec<FeedWebCommentEntry>, #[serde(default)] pub page_token: String, #[serde(default)] pub page_size: i32, #[serde(default)] pub has_more: bool, #[serde(default)] pub total: i32, #[serde(default)] pub header: Value }

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedCommentDraft {
    #[serde(default)] pub item_id: String,
    #[serde(default)] pub parent_id: String,
    #[serde(default)] pub level: i32,
    #[serde(default)] pub text: String,
    #[serde(default)] pub emojis: Vec<FeedCommentEmoji>,
    #[serde(default)] pub format: Option<String>,
    #[serde(default)] pub text_slice: Vec<Value>,
    #[serde(default)] pub at_slice: Vec<Value>,
    #[serde(default)] pub link_slice: Vec<Value>,
    #[serde(default)] pub images: Vec<FeedUploadedImage>,
}
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct FeedCommentEmoji { pub id: String, pub name: String }
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedUploadedImage { pub id: String, pub url: String, #[serde(default, deserialize_with = "de_string_or_number")] pub width: String, #[serde(default, deserialize_with = "de_string_or_number")] pub height: String, #[serde(default, deserialize_with = "de_string_or_number")] pub size: String, #[serde(default)] pub format: String }

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedCreationCounts { #[serde(default, deserialize_with = "de_string_or_number")] pub pass: String, #[serde(default, deserialize_with = "de_string_or_number")] pub pending: String, #[serde(default, deserialize_with = "de_string_or_number")] pub reject: String, #[serde(default, deserialize_with = "de_string_or_number")] pub trash: String, #[serde(default, deserialize_with = "de_string_or_number")] pub draft: String }

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedDraftPayload {
    pub title: String,
    pub game_id: i32,
    pub cate_id: i32,
    #[serde(default)] pub content_category_id: i32,
    #[serde(default)] pub tag_ids: Vec<i64>,
    pub view_kind: i32,
    #[serde(default)] pub text: String,
    #[serde(default)] pub images: Vec<FeedUploadedImage>,
    #[serde(default)] pub cover_image_id: String,
    #[serde(default)] pub draft_id: String,
    #[serde(default)] pub pre_publish_on: bool,
    #[serde(default)] pub is_aigc_statement_on: bool,
    #[serde(default)] pub download_enable: i32,
    #[serde(default)] pub origin: i32,
    #[serde(default)] pub published_at_ts: String,
    #[serde(default)] pub volume_id: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedUploadTicket { pub upload_url: String, #[serde(default)] pub address_url: String, pub method: String, #[serde(default)] pub body: std::collections::HashMap<String, String> }

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedSimpleResult { #[serde(default)] pub id: String, #[serde(default, deserialize_with = "de_string_or_number")] pub item_number: String }

fn de_string_or_number<'de, D>(d: D) -> Result<String, D::Error>
where D: serde::Deserializer<'de> {
    Ok(match Option::<Value>::deserialize(d)? {
        Some(Value::String(s)) => s,
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    })
}

/// 兼容官方开关字段的多种形态：`0/1` 数字、`true/false`、`"1"/"true"`。
fn de_flag<'de, D>(d: D) -> Result<bool, D::Error>
where D: serde::Deserializer<'de> {
    Ok(match Option::<Value>::deserialize(d)? {
        Some(Value::Bool(flag)) => flag,
        Some(Value::Number(number)) => number
            .as_i64()
            .map(|value| value != 0)
            .or_else(|| number.as_f64().map(|value| value != 0.0))
            .unwrap_or(false),
        Some(Value::String(value)) => matches!(
            value.trim().to_ascii_lowercase().as_str(),
            "1" | "true" | "on" | "yes"
        ),
        _ => false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_numeric_and_boolean_cate_flags() {
        let numeric: FeedGameCate = serde_json::from_value(serde_json::json!({
            "id": 14, "gameId": 1, "name": "推荐", "kind": 30,
            "defaultSortType": 1, "allowedViewKinds": [],
            "bannerOnOff": 0, "headlineOnOff": 1, "billboardOnOff": 0
        }))
        .unwrap();
        assert!(!numeric.banner_on_off);
        assert!(numeric.headline_on_off);
        assert!(!numeric.billboard_on_off);

        let boolean: FeedGameCate = serde_json::from_value(serde_json::json!({
            "id": 1, "name": "官方", "kind": 100,
            "bannerOnOff": true, "headlineOnOff": false, "billboardOnOff": "1"
        }))
        .unwrap();
        assert!(boolean.banner_on_off);
        assert!(!boolean.headline_on_off);
        assert!(boolean.billboard_on_off);
    }

    #[test]
    fn parses_web_game_board_response_with_icons() {
        let response: FeedBoardResponse = serde_json::from_value(serde_json::json!({
            "list": [{
                "game": {
                    "gameId": 1, "name": "明日方舟",
                    "iconUrl": "https://example.com/icon.png",
                    "pcBackgroundUrl": "https://example.com/pc_bg.png",
                    "underlyingGraph": {"url": "https://example.com/bg.png", "darkModeUrl": "https://example.com/bg_dark.png"}
                },
                "cates": [{
                    "id": 1, "gameId": 1, "name": "官方", "description": "",
                    "kind": 100, "defaultSortType": 2, "allowedViewKinds": [],
                    "icon": {"url": "https://example.com/cate.svg", "width": 40, "height": 40},
                    "monoIcon": {"url": "https://example.com/mono.png", "width": 150, "height": 150},
                    "contentCategories": [{"id": 1, "name": "资讯", "icon": {"url": "https://example.com/news.png"}}],
                    "bannerOnOff": 0, "headlineOnOff": 0, "billboardOnOff": 0
                }]
            }],
            "homeTabs": [{"name": "版区", "kind": "GAME"}]
        }))
        .unwrap();
        assert_eq!(response.home_tabs.len(), 1);
        let game = &response.list[0].game;
        assert_eq!(game.pc_background_url, "https://example.com/pc_bg.png");
        assert_eq!(game.underlying_graph.dark_mode_url, "https://example.com/bg_dark.png");
        let cate = &response.list[0].cates[0];
        assert_eq!(cate.icon.url, "https://example.com/cate.svg");
        assert_eq!(cate.icon.width, "40");
        assert_eq!(cate.content_categories[0].icon.url, "https://example.com/news.png");
    }
}
