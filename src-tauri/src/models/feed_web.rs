//! 网页版 Feed 的扩展数据模型（版区、话题、搜索聚合、创作与互动设置）。
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedGameCate {
    pub id: i64,
    pub name: String,
    pub kind: i32,
    pub default_sort_type: i32,
    pub allowed_view_kinds: Vec<i32>,
    pub content_categories: Vec<FeedContentCategory>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub banner_on_off: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub headline_on_off: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub billboard_on_off: Option<bool>,
}
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FeedContentCategory { pub id: i32, pub name: String }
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
pub struct FeedBoardResponse { pub list: Vec<FeedWebGameEntry> }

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
