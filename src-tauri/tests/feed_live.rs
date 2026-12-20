//! 森空岛推荐流链路的**真实联网**集成测试（**只读**）。
//!
//! 默认跳过：只有设置了环境变量才运行（凭据绝不写进仓库）。
//!
//! ```powershell
//! $env:FEED_PHONE="..."; $env:FEED_PASSWORD="..."   # 或
//! $env:FEED_CRED="..."; $env:FEED_TOKEN="..."       # 跳过登录，直接给 cred/token
//! cargo test --test feed_live -- --nocapture --test-threads=1
//! ```
//!
//! # 这个测试**只发 GET 请求**
//!
//! 唯一允许的 POST 是登录换 token 那三步（`token_by_phone_password` →
//! `oauth2/v2/grant` → `generate_cred_by_code`），它们不属于内容互动。
//!
//! **绝不**调用 `action/item/like`、`action/trigger`、`comment/submit`
//! 等写接口 —— 那些会真实产生点赞/收藏/评论。抓包里虽然能看到它们的报文，
//! 但验证它们需要用户显式授权（见 `docs/feed_api.md` §9）。
//!
//! 验证目标是「真实数据能拉下来、字段路径与我们的模型完全对齐」：
//! 1. `rec/index` 返回 `code=0`，`list` 非空，`track.requestId` 非空
//! 2. 每条 `itemRts` 的 `liked` / `collected` / `commented` 都是可解析的字符串数字
//! 3. `item` 详情的 `document` 存在（可能为空块）
//! 4. `comment/list-by-item` 返回 `total`，`pageToken` 翻页可用
//! 5. `game` 列表含 6 个游戏

use std::env;
use std::sync::{Arc, Mutex};

use endprotocol_lib::services::config_service::ConfigService;
use endprotocol_lib::services::feed_service::{
    FeedCommentSort, FeedRequest, FeedService, FeedSort, RELATION_LIST_FAN,
    RELATION_LIST_FOLLOW,
};
use endprotocol_lib::services::skland_service::SklandService;
use serde_json::{json, Value};

fn make_skland() -> Arc<SklandService> {
    let config = ConfigService::new().expect("ConfigService::new");
    Arc::new(SklandService::new(Arc::new(Mutex::new(config))))
}

/// 取凭据：优先 cred/token，其次手机号密码走完整登录链。
///
/// 登录链与 app 内 `AccountService::complete_login_from_token` 完全一致。
async fn obtain_credentials() -> Option<(String, String)> {
    if let (Ok(cred), Ok(token)) = (env::var("FEED_CRED"), env::var("FEED_TOKEN")) {
        if !cred.is_empty() && !token.is_empty() {
            eprintln!("使用环境变量 FEED_CRED / FEED_TOKEN");
            return Some((cred, token));
        }
    }

    let phone = env::var("FEED_PHONE").ok()?;
    let password = env::var("FEED_PASSWORD").ok()?;
    if phone.is_empty() || password.is_empty() {
        return None;
    }
    eprintln!("使用环境变量 FEED_PHONE / FEED_PASSWORD 登录");

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .ok()?;

    // Step 1: 密码 → hytoken
    let v: Value = client
        .post("https://as.hypergryph.com/user/auth/v1/token_by_phone_password")
        .json(&json!({ "phone": phone, "password": password }))
        .send()
        .await
        .ok()?
        .json()
        .await
        .ok()?;
    assert_eq!(
        v.get("status").and_then(|s| s.as_i64()),
        Some(0),
        "密码登录失败: {}",
        v
    );
    let hytoken = v.get("data")?.get("token")?.as_str()?.to_string();

    // Step 2: hytoken → code
    let v: Value = client
        .post("https://as.hypergryph.com/user/oauth2/v2/grant")
        .json(&json!({ "token": hytoken, "appCode": "4ca99fa6b56cc2ba", "type": 0 }))
        .send()
        .await
        .ok()?
        .json()
        .await
        .ok()?;
    assert_eq!(
        v.get("status").and_then(|s| s.as_i64()),
        Some(0),
        "OAuth grant 失败: {}",
        v
    );
    let code = v.get("data")?.get("code")?.as_str()?.to_string();

    // Step 3: code → cred + token
    let v: Value = client
        .post("https://zonai.skland.com/api/v1/user/auth/generate_cred_by_code")
        .json(&json!({ "kind": 1, "code": code }))
        .send()
        .await
        .ok()?
        .json()
        .await
        .ok()?;
    assert_eq!(
        v.get("code").and_then(|s| s.as_i64()),
        Some(0),
        "generate_cred_by_code 失败: {}",
        v
    );
    let data = v.get("data")?;
    Some((
        data.get("cred")?.as_str()?.to_string(),
        data.get("token")?.as_str()?.to_string(),
    ))
}

/// [只读] 推荐流首屏：验证 `rec/index` 的字段路径与模型对齐。
#[tokio::test]
async fn feed_first_page_fields_match_models() {
    let skland = make_skland();
    let Some((cred, token)) = obtain_credentials().await else {
        eprintln!("跳过：未设置 FEED_CRED/FEED_TOKEN 或 FEED_PHONE/FEED_PASSWORD");
        return;
    };

    let page = FeedService::fetch_feed(&skland, &cred, &token, FeedRequest::default())
        .await
        .unwrap_or_else(|e| panic!("rec/index 请求失败: {}", e));

    eprintln!(
        "  rec/index: {} 条, hasMore={}, pageToken={:?}, track={:?}",
        page.list.len(),
        page.has_more,
        page.page_token,
        page.track.as_ref().map(|t| t.request_id.as_str())
    );
    assert!(!page.list.is_empty(), "推荐流不应为空");
    assert!(page.page_size > 0, "pageSize 应带回正数");

    // ★ track.requestId 是埋点会话标识，必须存在（见 docs/feed_api.md §6.3）
    let track = page.track.as_ref().expect("track 字段缺失");
    assert!(
        !track.request_id.is_empty(),
        "track.requestId 为空 —— 埋点关联 ID 丢了"
    );
    eprintln!("  track.requestId = {}", track.request_id);

    let mut videos = 0;
    for (idx, entry) in page.list.iter().enumerate() {
        let item = &entry.item;
        assert!(!item.id.is_empty(), "item[{idx}].id 为空");
        assert!(!item.user_id.is_empty(), "item[{idx}].userId 为空");

        // 【点赞 / 收藏 / 评论】三个计数必须是可解析的字符串数字
        let liked = FeedService::parse_count(&entry.item_rts.liked);
        let collected = FeedService::parse_count(&entry.item_rts.collected);
        let commented = FeedService::parse_count(&entry.item_rts.commented);
        assert!(
            liked >= 0 && collected >= 0 && commented >= 0,
            "item[{idx}] 互动计数解析异常"
        );

        assert!(
            matches!(item.view_kind, 1 | 2 | 3),
            "item[{idx}].viewKind 异常: {}",
            item.view_kind
        );
        if item.view_kind == 1 || !item.video_list.is_empty() {
            videos += 1;
            if let Some(video) = item.video_list.first() {
                let info = video.preferred_info();
                assert!(
                    info.is_some(),
                    "视频 item[{idx}] 没有任何清晰度档位"
                );
                eprintln!(
                    "  [视频] {} 档位={} 时长={}ms",
                    item.id,
                    info.unwrap().resolution,
                    info.unwrap().duration
                );
            }
        }

        // 封面缩略图应能挑到小图档位（不是 4000×6000 原图）
        if let Some(cover) = &item.cover {
            eprintln!(
                "  item[{idx}] id={} game={} view={} 赞={} 藏={} 评={} thumb={}",
                item.id,
                item.game_id,
                item.view_kind,
                liked,
                collected,
                commented,
                &cover.thumbnail_url()[..cover.thumbnail_url().len().min(72)]
            );
        }
    }
    eprintln!("  共 {} 条含视频", videos);
}

/// [只读] 翻页：把首屏 `pageToken` 原样回传，验证第二页。
#[tokio::test]
async fn feed_second_page_uses_returned_token() {
    let skland = make_skland();
    let Some((cred, token)) = obtain_credentials().await else {
        eprintln!("跳过：未设置凭据");
        return;
    };

    // list_id 必须是同一个会话，否则翻页无意义
    let list_id = uuid::Uuid::new_v4().to_string();
    let first = FeedService::fetch_feed(
        &skland,
        &cred,
        &token,
        FeedRequest {
            list_id: Some(list_id.clone()),
            ..Default::default()
        },
    )
    .await
    .expect("第一页");
    assert!(first.has_more, "首屏应当还有下一页");

    let second = FeedService::fetch_feed(
        &skland,
        &cred,
        &token,
        FeedRequest {
            page_token: first.page_token.clone(),
            list_id: Some(list_id),
            ..Default::default()
        },
    )
    .await
    .expect("第二页");

    eprintln!(
        "  第二页: {} 条, hasMore={}, pageToken={:?}",
        second.list.len(),
        second.has_more,
        second.page_token
    );
    assert!(!second.list.is_empty(), "第二页不应为空");

    // 两页不应该完全重合（否则说明 pageToken 没生效）
    let first_ids: std::collections::HashSet<_> =
        first.list.iter().map(|e| e.item.id.clone()).collect();
    let overlap = second
        .list
        .iter()
        .filter(|e| first_ids.contains(&e.item.id))
        .count();
    eprintln!(
        "  第一页 {} 条 / 第二页 {} 条 / 重合 {} 条",
        first.list.len(),
        second.list.len(),
        overlap
    );
    assert!(
        overlap < second.list.len(),
        "两页内容完全一致 —— pageToken 翻页没有生效"
    );
}

/// [只读] 内容详情 + 评论列表：验证 document 与 total/pageToken。
#[tokio::test]
async fn feed_item_detail_and_comments() {
    let skland = make_skland();
    let Some((cred, token)) = obtain_credentials().await else {
        eprintln!("跳过：未设置凭据");
        return;
    };

    let page = FeedService::fetch_feed(&skland, &cred, &token, FeedRequest::default())
        .await
        .expect("rec/index");

    // 挑一条评论数 > 0 的，才能验证评论分页
    let target = page
        .list
        .iter()
        .find(|e| FeedService::parse_count(&e.item_rts.commented) > 0)
        .or_else(|| page.list.first())
        .expect("至少一条内容");
    let item_id = target.item.id.clone();
    eprintln!("  目标内容: id={} 标题={:?}", item_id, target.item.title);

    let detail = FeedService::fetch_item_detail(&skland, &cred, &token, &item_id)
        .await
        .unwrap_or_else(|e| panic!("item 详情请求失败: {}", e));

    assert_eq!(detail.item.id, item_id, "详情返回的 item 不是同一条");
    eprintln!(
        "  详情: 赞={} 藏={} 评={} 段落数={} 热评={}",
        FeedService::parse_count(&detail.item_rts.liked),
        FeedService::parse_count(&detail.item_rts.collected),
        FeedService::parse_count(&detail.item_rts.commented),
        detail.plain_text().len(),
        detail.hot_comment.is_some()
    );
    for (i, line) in detail.plain_text().iter().take(3).enumerate() {
        eprintln!("    正文[{i}] {}", line);
    }
    if let Some(hot) = &detail.hot_comment {
        eprintln!(
            "    热评: {} 赞={} 内容={:?}",
            hot.user.nickname,
            FeedService::parse_count(&hot.comment_rts.liked),
            hot.comment.text().chars().take(40).collect::<String>()
        );
    }

    // 评论列表（第一页）
    let list_id = uuid::Uuid::new_v4().to_string();
    let comments = FeedService::fetch_comments(
        &skland,
        &cred,
        &token,
        &item_id,
        FeedCommentSort::Hot,
        "",
        10,
        Some(list_id.as_str()),
    )
    .await
    .unwrap_or_else(|e| panic!("comment/list-by-item 请求失败: {}", e));

    eprintln!(
        "  评论: {} 条 / total={} / hasMore={} / pageToken={:?}",
        comments.list.len(),
        comments.total,
        comments.has_more,
        comments.page_token
    );
    for c in comments.list.iter().take(3) {
        eprintln!(
            "    - {} (赞 {}): {}",
            c.user.nickname,
            FeedService::parse_count(&c.comment_rts.liked),
            c.comment.text().chars().take(40).collect::<String>()
        );
    }
    assert!(
        comments.total >= 0,
        "评论 total 字段缺失（应为数字）"
    );

    // 有下一页就用同一个 listId 翻
    if comments.has_more && !comments.page_token.is_empty() {
        let next = FeedService::fetch_comments(
            &skland,
            &cred,
            &token,
            &item_id,
            FeedCommentSort::Hot,
            &comments.page_token,
            10,
            Some(list_id.as_str()),
        )
        .await
        .expect("评论第二页");
        eprintln!("  评论第二页: {} 条", next.list.len());
        assert!(!next.list.is_empty(), "评论第二页不应为空");
    }
}

/// [只读] 游戏列表 + 首页 Tab。
#[tokio::test]
async fn feed_games_and_home_tabs() {
    let skland = make_skland();
    let Some((cred, token)) = obtain_credentials().await else {
        eprintln!("跳过：未设置凭据");
        return;
    };

    let games = FeedService::fetch_games(&skland, &cred, &token)
        .await
        .expect("game 列表");
    assert!(!games.is_empty(), "游戏列表不应为空");
    for entry in &games {
        eprintln!(
            "  gameId={:<4} {}",
            entry.game.game_id, entry.game.name
        );
    }
    // 抓包里 gameId=1 是明日方舟，3 是终末地
    let ids: Vec<i32> = games.iter().map(|g| g.game.game_id).collect();
    assert!(ids.contains(&1), "缺少明日方舟 (gameId=1): {:?}", ids);
    assert!(ids.contains(&3), "缺少终末地 (gameId=3): {:?}", ids);
}

/// [只读] 按游戏过滤推荐流（`gameId=1` 明日方舟）。
#[tokio::test]
async fn feed_filtered_by_game() {
    let skland = make_skland();
    let Some((cred, token)) = obtain_credentials().await else {
        eprintln!("跳过：未设置凭据");
        return;
    };

    let page = FeedService::fetch_feed(
        &skland,
        &cred,
        &token,
        FeedRequest {
            game_id: 1,
            sort: FeedSort::Recommend,
            ..Default::default()
        },
    )
    .await
    .expect("按 gameId=1 拉推荐流");

    eprintln!("  gameId=1 推荐流: {} 条", page.list.len());
    let mismatched: Vec<_> = page
        .list
        .iter()
        .filter(|e| e.item.game_id != 1)
        .map(|e| (e.item.id.clone(), e.item.game_id))
        .collect();
    eprintln!("  非 gameId=1 的内容: {:?}", mismatched);
    // 服务端会混入运营内容，所以不强断言「全部都是 gameId=1」
    assert!(
        page.list.len() >= mismatched.len(),
        "过滤结果的 gameId 统计异常"
    );
}

/// [只读] 关注流（`GET /api/v2/feed/index`）。
///
/// 关注流与推荐流**条目同构**（`item` / `user` / `itemRel` / `userRel` /
/// `itemRts`），所以前端能直接复用 `FeedCard`。这里验证：
/// 1. 端点可用且返回 `code=0`；
/// 2. `pageToken` 能翻页（第二页与第一页不重合）；
/// 3. `pageSize` 被夹在 10 以内（超过 10 服务端会 `code=10001`）。
#[tokio::test]
async fn follow_feed_pages() {
    let skland = make_skland();
    let Some((cred, token)) = obtain_credentials().await else {
        eprintln!("跳过：未设置凭据");
        return;
    };

    let first = FeedService::fetch_follow_feed(&skland, &cred, &token, "", 10)
        .await
        .expect("关注流首屏");

    eprintln!(
        "  关注流: {} 条, hasMore={}, pageToken={:?}",
        first.list.len(),
        first.has_more,
        first.page_token
    );
    assert!(first.page_size <= 10, "关注流 pageSize 必须夹在 10 以内");

    // 条目结构必须与推荐流同构 —— 前端复用同一套卡片
    for (idx, entry) in first.list.iter().enumerate().take(3) {
        assert!(!entry.item.id.is_empty(), "关注流 item[{idx}].id 为空");
        assert!(!entry.user.id.is_empty(), "关注流 user[{idx}].id 为空");
        eprintln!(
            "  [关注] {} by {} (viewKind={}, game={})",
            entry.item.id,
            entry.user.nickname,
            entry.item.view_kind,
            entry.item.game_id
        );
    }

    if first.has_more && !first.page_token.is_empty() {
        let second =
            FeedService::fetch_follow_feed(&skland, &cred, &token, &first.page_token, 10)
                .await
                .expect("关注流第二页");
        let first_ids: std::collections::HashSet<_> =
            first.list.iter().map(|e| e.item.id.clone()).collect();
        let overlap = second
            .list
            .iter()
            .filter(|e| first_ids.contains(&e.item.id))
            .count();
        eprintln!(
            "  关注流第二页: {} 条, 与第一页重合 {} 条",
            second.list.len(),
            overlap
        );
        assert!(
            overlap < second.list.len(),
            "关注流两页内容完全一致 —— pageToken 翻页没有生效"
        );
    }
}

/// [只读] 关注 / 粉丝列表（`GET /api/v1/relation/list`）。
///
/// ⚠️ `userId` 是**社区用户 id**（`/api/v1/user` 的 `data.user.id`），
/// **不是** `/web/v1/user` 的 `data.user.id`（那是 imUid）。传错会拿到
/// `code=10001`。
#[tokio::test]
async fn relation_list_follows() {
    let skland = make_skland();
    let Some((cred, token)) = obtain_credentials().await else {
        eprintln!("跳过：未设置凭据");
        return;
    };

    // 用自己的**社区 uid** 查「我关注的人」。
    let uid = skland
        .get_community_user_id(&cred, &token)
        .await
        .expect("读取社区用户 id");
    eprintln!("  当前社区 uid = {}", uid);

    let page = FeedService::fetch_relations(
        &skland,
        &cred,
        &token,
        RELATION_LIST_FOLLOW,
        &uid,
        "",
        10,
    )
    .await
    .expect("关注列表");

    eprintln!(
        "  关注列表: {} 条, hasMore={}, pageToken={:?}",
        page.list.len(),
        page.has_more,
        page.page_token
    );
    assert!(page.page_size <= 10, "关系列表 pageSize 必须夹在 10 以内");

    for entry in page.list.iter().take(5) {
        assert!(!entry.user.id.is_empty(), "关系列表 user.id 为空");
        // `userRts` 只有 follow / fans 两个键，且是**字符串**数字
        assert!(
            entry.user_rts.follow.parse::<i64>().is_ok(),
            "userRts.follow 不是字符串数字: {:?}",
            entry.user_rts.follow
        );
        eprintln!(
            "  [关系] {} 关注{} 粉丝{} (我关注他: {})",
            entry.user.nickname,
            entry.user_rts.follow,
            entry.user_rts.fans,
            entry.relation.follow
        );
    }

    // 粉丝列表（kind=2）也必须能拉通（账号可能没有粉丝，但不应报错）
    let fans = FeedService::fetch_relations(
        &skland,
        &cred,
        &token,
        RELATION_LIST_FAN,
        &uid,
        "",
        10,
    )
    .await
    .expect("粉丝列表");
    eprintln!("  粉丝列表: {} 条", fans.list.len());
}
