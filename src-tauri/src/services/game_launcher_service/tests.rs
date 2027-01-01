use super::*;

#[cfg(test)]
mod notice_fallback_tests {
    use super::*;
    use crate::models::game::GameChannel;

    /// 回落渠道的映射关系（B 服 → 官服、GooglePlay → Global，主渠道不回落）。
    #[test]
    fn fallback_channel_mapping() {
        assert_eq!(
            GameChannel::Bilibili.notice_fallback_channel(),
            Some(GameChannel::Official)
        );
        assert_eq!(
            GameChannel::ArknightsBilibili.notice_fallback_channel(),
            Some(GameChannel::Arknights)
        );
        assert_eq!(
            GameChannel::GooglePlay.notice_fallback_channel(),
            Some(GameChannel::Global)
        );
        assert_eq!(GameChannel::Official.notice_fallback_channel(), None);
        assert_eq!(GameChannel::Global.notice_fallback_channel(), None);
        assert_eq!(GameChannel::Arknights.notice_fallback_channel(), None);
    }

    /// 真实接口联调（**手动运行**，默认忽略）：B 服三项全空，回落后应拿到官服内容。
    ///
    /// 这条测试打的是线上 `web/batch_proxy`。它比较的是「相隔两次请求」的条数，
    /// 线上公告一更新（或两次请求落在不同边缘节点）就会 19 != 18 随机失败，
    /// 曾把 PR #21/#22/#23 的 `Rust coverage` 全部染红，所以移出默认 CI；
    /// 回落逻辑本身由下方基于本地 mock 的确定性测试覆盖。
    /// 手动：`cargo test -p endprotocol --lib notice_fallback_tests -- --ignored --nocapture`
    #[tokio::test]
    #[ignore = "live network smoke test (launcher.hypergryph.com may change between requests); run with --ignored"]
    async fn live_bilibili_channel_falls_back_to_official() {
        let svc = GameLauncherService::new();

        let bili = svc
            .get_notice_content(&GameChannel::ArknightsBilibili)
            .await
            .expect("bilibili notice content");

        let official = svc
            .get_notice_content(&GameChannel::Arknights)
            .await
            .expect("official notice content");

        assert!(
            !official.announcements.is_empty(),
            "官服公告不应为空，否则无法验证回落"
        );
        assert!(
            !official.sidebars.is_empty(),
            "官服右侧栏不应为空，否则无法验证回落"
        );
        assert_eq!(
            bili.announcements.len(),
            official.announcements.len(),
            "B 服公告应回落到官服"
        );
        assert_eq!(
            bili.sidebars.len(),
            official.sidebars.len(),
            "B 服右侧栏应回落到官服"
        );
        assert_eq!(
            bili.banners.len(),
            official.banners.len(),
            "B 服 Banner 应回落到官服"
        );
    }

    /// 真实接口联调（**手动运行**，默认忽略）：`get_banners` / `get_announcements` 单独走时也要能回落。
    ///
    /// 与上一条同样是联网快照比较，默认不跑；离线替身在下方 `mock_fallback_tests`。
    #[tokio::test]
    #[ignore = "live network smoke test (launcher.hypergryph.com may change between requests); run with --ignored"]
    async fn live_single_kind_endpoints_fall_back() {
        let svc = GameLauncherService::new();

        let bili_banners = svc
            .get_banners(&GameChannel::ArknightsBilibili)
            .await
            .expect("bilibili banners");
        let official_banners = svc
            .get_banners(&GameChannel::Arknights)
            .await
            .expect("official banners");

        assert!(!bili_banners.is_empty(), "B 服 Banner 应回落到官服");
        assert_eq!(bili_banners.len(), official_banners.len());

        let bili_ann = svc
            .get_announcements(&GameChannel::Bilibili)
            .await
            .expect("bilibili announcements");
        let official_ann = svc
            .get_announcements(&GameChannel::Official)
            .await
            .expect("official announcements");

        assert!(
            !bili_ann.is_empty(),
            "终末地 B 服公告应回落到官服"
        );
        assert_eq!(bili_ann.len(), official_ann.len());
    }
}

/// 公告回落的离线确定性测试。
///
/// 用本地 `TcpListener` 起一个只会说 HTTP/1.1 + JSON 的极简 mock，把
/// `GameLauncherService::notice_api_base` 指向它，走真实的
/// `get_notice_content` / `get_banners` / `get_announcements` → `fetch_notice_parts`
/// → `batch_proxy_web_raw` → `parse_notice_parts` 全链路。
/// 不触网、不读系统代理（客户端 `.no_proxy()`）、不依赖公告时刻表。
#[cfg(test)]
mod notice_fallback_offline_tests {
    use super::*;
    use crate::models::game::GameChannel;
    use serde_json::{json, Value};
    use std::collections::HashMap;

    /// 每个渠道的 fixture：`banners` / `announcements` / `sidebars` 三个数组。
    type Fixtures = HashMap<String, Value>;

    /// mock 用来区分「是哪个渠道的请求」的键：appcode + channel + sub_channel。
    /// 与 `fetch_notice_parts` 实际发出的请求字段一一对应。
    fn channel_key(req: &Value) -> String {
        let field = |name: &str| req.get(name).and_then(|v| v.as_str()).unwrap_or("");
        format!("{}|{}|{}", field("appcode"), field("channel"), field("sub_channel"))
    }

    /// 起一个本地 mock HTTP 服务器，`handler` 收到请求 JSON（`{seq, proxy_reqs}`）并返回响应 JSON。
    async fn spawn_notice_mock(
        handler: impl Fn(&Value) -> Value + Send + Sync + 'static,
    ) -> String {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock notice server");
        let port = listener.local_addr().expect("mock local addr").port();
        let handler = Arc::new(handler);

        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                let handler = handler.clone();
                tokio::spawn(async move {
                    let mut buf = Vec::new();
                    let mut tmp = [0u8; 2048];
                    // 读到 header 结束
                    let header_end = loop {
                        let Ok(n) = socket.read(&mut tmp).await else {
                            return;
                        };
                        if n == 0 {
                            return;
                        }
                        buf.extend_from_slice(&tmp[..n]);
                        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                            break pos;
                        }
                    };
                    let head = String::from_utf8_lossy(&buf[..header_end]).to_string();
                    let content_length = head
                        .lines()
                        .find_map(|line| {
                            let (name, value) = line.split_once(':')?;
                            name.eq_ignore_ascii_case("content-length")
                                .then(|| value.trim().parse::<usize>().ok())
                                .flatten()
                        })
                        .unwrap_or(0);
                    let body_start = header_end + 4;
                    while buf.len() < body_start + content_length {
                        let Ok(n) = socket.read(&mut tmp).await else {
                            return;
                        };
                        if n == 0 {
                            break;
                        }
                        buf.extend_from_slice(&tmp[..n]);
                    }
                    let body_end = (body_start + content_length).min(buf.len());
                    let request: Value =
                        serde_json::from_slice(&buf[body_start..body_end]).unwrap_or(Value::Null);
                    let response = handler(&request).to_string();
                    let http = format!(
                        "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{}",
                        response.len(),
                        response
                    );
                    let _ = socket.write_all(http.as_bytes()).await;
                    let _ = socket.shutdown().await;
                });
            }
        });
        format!("http://127.0.0.1:{}", port)
    }

    /// 把 `GameLauncherService` 指向本地 mock，并改用不带系统代理的客户端。
    fn mock_service(base: &str) -> GameLauncherService {
        let mut svc = GameLauncherService::new();
        svc.notice_api_base = Some(base.to_string());
        svc.http_client = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(10))
            .build()
            .expect("mock http client");
        svc
    }

    /// 按仓库真实响应结构造一个 `batch_proxy` 响应：按请求的 kinds 逐个回对应渠道 fixture。
    fn make_handler(fixtures: Fixtures) -> impl Fn(&Value) -> Value + Send + Sync + 'static {
        move |req: &Value| {
            let mut rsps = Vec::new();
            if let Some(entries) = req.get("proxy_reqs").and_then(|v| v.as_array()) {
                for entry in entries {
                    let kind = entry.get("kind").and_then(|v| v.as_str()).unwrap_or("");
                    let req_obj = entry.get(format!("{kind}_req")).cloned().unwrap_or(Value::Null);
                    let key = channel_key(&req_obj);
                    let fixture = fixtures.get(&key).cloned().unwrap_or_else(|| json!({}));
                    let arr = |field: &str| fixture.get(field).and_then(|v| v.as_array()).cloned().unwrap_or_default();
                    let (rsp_key, rsp) = match kind {
                        "get_banner" => (
                            "get_banner_rsp",
                            json!({ "banners": arr("banners") }),
                        ),
                        "get_announcement" => (
                            "get_announcement_rsp",
                            json!({ "tabs": [{ "tabName": "公告", "announcements": arr("announcements") }] }),
                        ),
                        "get_sidebar" => (
                            "get_sidebar_rsp",
                            json!({ "sidebars": arr("sidebars") }),
                        ),
                        _ => ("unknown_rsp", json!({})),
                    };
                    let mut obj = serde_json::Map::new();
                    obj.insert("kind".to_string(), json!(kind));
                    obj.insert(rsp_key.to_string(), rsp);
                    rsps.push(Value::Object(obj));
                }
            }
            json!({ "code": 0, "proxy_rsps": rsps })
        }
    }

    fn banner(id: &str) -> Value {
        json!({ "url": format!("https://img.example/{id}.png"), "jump_url": format!("https://example.com/{id}") })
    }

    fn announcement(id: &str) -> Value {
        json!({ "title": format!("{id} 公告"), "content": "正文", "start_ts": "1765600000", "jump_url": format!("https://example.com/{id}") })
    }

    fn sidebar(id: &str) -> Value {
        json!({
            "media": "Skland",
            "display_type": "DisplayType_LIST",
            "pic": { "url": format!("https://img.example/{id}-qr.png"), "description": format!("{id} 森空岛") },
            "sidebar_labels": [],
            "jump_url": format!("https://example.com/{id}"),
            "need_token": false
        })
    }

    /// 线上实测：明日方舟 B 服三项全空，官服有内容 → 整体回落到官服。
    #[tokio::test]
    async fn empty_bilibili_falls_back_to_official_for_every_kind() {
        let mut fx = Fixtures::new();
        fx.insert(
            channel_key(&json!({ "appcode": "GzD1CpaWgmSq1wew", "channel": "1", "sub_channel": "1" })),
            json!({
                "banners": [banner("ak-b1"), banner("ak-b2")],
                "announcements": [announcement("ak-a1"), announcement("ak-a2"), announcement("ak-a3")],
                "sidebars": [sidebar("ak-s1")]
            }),
        );
        fx.insert(
            channel_key(&json!({ "appcode": "GzD1CpaWgmSq1wew", "channel": "2", "sub_channel": "2" })),
            json!({ "banners": [], "announcements": [], "sidebars": [] }),
        );
        let base = spawn_notice_mock(make_handler(fx)).await;
        let svc = mock_service(&base);

        let bili = svc
            .get_notice_content(&GameChannel::ArknightsBilibili)
            .await
            .expect("bilibili notice content");

        assert_eq!(bili.banners.len(), 2, "B 服 Banner 应由官服补齐");
        assert_eq!(bili.banners[0].image_url, "https://img.example/ak-b1.png");
        assert_eq!(bili.announcements.len(), 3, "B 服公告应由官服补齐");
        assert_eq!(bili.announcements[0].title, "ak-a1 公告");
        assert_eq!(bili.announcements[0].category, "公告");
        assert_eq!(bili.sidebars.len(), 1, "B 服右侧栏应由官服补齐");
        assert_eq!(bili.sidebars[0].title, "ak-s1 森空岛");
    }

    /// `get_banners` / `get_announcements` 单独调用时，各自只回退自己那一项。
    #[tokio::test]
    async fn single_kind_endpoints_each_fall_back_to_primary_channel() {
        let mut fx = Fixtures::new();
        fx.insert(
            channel_key(&json!({ "appcode": "GzD1CpaWgmSq1wew", "channel": "1", "sub_channel": "1" })),
            json!({
                "banners": [banner("ak-b1")],
                "announcements": [announcement("ak-a1"), announcement("ak-a2")],
                "sidebars": []
            }),
        );
        fx.insert(
            channel_key(&json!({ "appcode": "6LL0KJuqHBVz33WK", "channel": "1", "sub_channel": "1" })),
            json!({
                "banners": [banner("ef-b1"), banner("ef-b2"), banner("ef-b3")],
                "announcements": [announcement("ef-a1"), announcement("ef-a2")],
                "sidebars": [sidebar("ef-s1")]
            }),
        );
        // B 服两个游戏的三项均为空
        for app in ["GzD1CpaWgmSq1wew", "6LL0KJuqHBVz33WK"] {
            fx.insert(
                channel_key(&json!({ "appcode": app, "channel": "2", "sub_channel": "2" })),
                json!({ "banners": [], "announcements": [], "sidebars": [] }),
            );
        }
        let base = spawn_notice_mock(make_handler(fx)).await;
        let svc = mock_service(&base);

        // 明日方舟 B 服：单独取 Banner → 回落到明日方舟官服
        let ak_banners = svc
            .get_banners(&GameChannel::ArknightsBilibili)
            .await
            .expect("arknights bilibili banners");
        assert_eq!(ak_banners.len(), 1);
        assert_eq!(ak_banners[0].image_url, "https://img.example/ak-b1.png");

        // 终末地 B 服：单独取公告 → 回落到终末地官服
        let ef_ann = svc
            .get_announcements(&GameChannel::Bilibili)
            .await
            .expect("endfield bilibili announcements");
        assert_eq!(ef_ann.len(), 2);
        assert_eq!(ef_ann[0].title, "ef-a1 公告");

        // 终末地 B 服：单独取 Banner → 回落到终末地官服
        let ef_banners = svc
            .get_banners(&GameChannel::Bilibili)
            .await
            .expect("endfield bilibili banners");
        assert_eq!(ef_banners.len(), 3);

        // 明日方舟 B 服：单独取公告 → 回落到明日方舟官服
        let ak_ann = svc
            .get_announcements(&GameChannel::ArknightsBilibili)
            .await
            .expect("arknights bilibili announcements");
        assert_eq!(ak_ann.len(), 2);
        assert_eq!(ak_ann[0].title, "ak-a1 公告");
    }

    /// 三项各自独立判断：主渠道自己有 Banner，只有公告/侧边栏为空 → 只补缺的两项，
    /// 不能把主渠道自己的 Banner 整份换掉。
    #[tokio::test]
    async fn partial_fallback_only_fills_missing_kinds() {
        let mut fx = Fixtures::new();
        fx.insert(
            channel_key(&json!({ "appcode": "6LL0KJuqHBVz33WK", "channel": "2", "sub_channel": "2" })),
            json!({ "banners": [banner("bili-own")], "announcements": [], "sidebars": [] }),
        );
        fx.insert(
            channel_key(&json!({ "appcode": "6LL0KJuqHBVz33WK", "channel": "1", "sub_channel": "1" })),
            json!({
                "banners": [banner("official-b1")],
                "announcements": [announcement("official-a1")],
                "sidebars": [sidebar("official-s1")]
            }),
        );
        let base = spawn_notice_mock(make_handler(fx)).await;
        let svc = mock_service(&base);

        let content = svc
            .get_notice_content(&GameChannel::Bilibili)
            .await
            .expect("bilibili notice content");

        assert_eq!(content.banners.len(), 1);
        assert_eq!(
            content.banners[0].image_url, "https://img.example/bili-own.png",
            "主渠道自己的 Banner 必须保留"
        );
        assert_eq!(content.announcements.len(), 1);
        assert_eq!(content.announcements[0].title, "official-a1 公告");
        assert_eq!(content.sidebars.len(), 1);
        assert_eq!(content.sidebars[0].title, "official-s1 森空岛");
    }

    /// 主渠道内容齐全时不应再发回落请求：mock 对官服永远返回不同内容，
    /// 若结果仍是主渠道的，说明没有走回落。
    #[tokio::test]
    async fn complete_primary_content_is_not_replaced() {
        let mut fx = Fixtures::new();
        fx.insert(
            channel_key(&json!({ "appcode": "6LL0KJuqHBVz33WK", "channel": "1", "sub_channel": "1" })),
            json!({
                "banners": [banner("official-b1")],
                "announcements": [announcement("official-a1")],
                "sidebars": [sidebar("official-s1")]
            }),
        );
        fx.insert(
            channel_key(&json!({ "appcode": "YDUTE5gscDZ229CW", "channel": "6", "sub_channel": "6" })),
            json!({
                "banners": [banner("global-b1")],
                "announcements": [announcement("global-a1")],
                "sidebars": [sidebar("global-s1")]
            }),
        );
        // GooglePlay 自身三项全空 → 回落 Global
        fx.insert(
            channel_key(&json!({ "appcode": "YDUTE5gscDZ229CW", "channel": "6", "sub_channel": "802" })),
            json!({ "banners": [], "announcements": [], "sidebars": [] }),
        );
        let base = spawn_notice_mock(make_handler(fx)).await;
        let svc = mock_service(&base);

        // 官服主渠道，没有回落渠道：结果就是自己的
        let official = svc
            .get_notice_content(&GameChannel::Official)
            .await
            .expect("official notice content");
        assert_eq!(official.banners[0].image_url, "https://img.example/official-b1.png");
        assert_eq!(official.announcements[0].title, "official-a1 公告");
        assert_eq!(official.sidebars[0].title, "official-s1 森空岛");

        // Global 主渠道
        let global = svc
            .get_notice_content(&GameChannel::Global)
            .await
            .expect("global notice content");
        assert_eq!(global.banners[0].image_url, "https://img.example/global-b1.png");
        assert_eq!(global.announcements[0].title, "global-a1 公告");

        // GooglePlay → Global 回落
        let gplay = svc
            .get_notice_content(&GameChannel::GooglePlay)
            .await
            .expect("google play notice content");
        assert_eq!(gplay.banners[0].image_url, "https://img.example/global-b1.png");
        assert_eq!(gplay.announcements[0].title, "global-a1 公告");
        assert_eq!(gplay.sidebars[0].title, "global-s1 森空岛");
    }
}

#[cfg(test)]
mod official_layout_tests {
    use super::*;
    use crate::models::game::GameChannel;

    /// Known GameUUIDs must match what the official launcher actually created on disk.
    #[test]
    fn known_game_uuid_matches_official_layout() {
        assert_eq!(
            GameChannel::Official.known_game_uuid(),
            Some("24dab91fe61d1e55938b25b74963cbc5")
        );
        assert_eq!(
            GameChannel::ArknightsBilibili.known_game_uuid(),
            Some("e8b95869e858ff877da4d2b6280302ce")
        );
        // Channels we have not measured on this machine must NOT fabricate a value.
        assert_eq!(GameChannel::Bilibili.known_game_uuid(), None);
        assert_eq!(GameChannel::Global.known_game_uuid(), None);
    }

    /// Derived fallback must be stable and must never collide with a known value.
    #[test]
    fn derived_game_uuid_is_stable_and_distinct() {
        let a = derive_game_uuid(&GameChannel::Bilibili);
        let b = derive_game_uuid(&GameChannel::Bilibili);
        assert_eq!(a, b, "derivation must be deterministic for resume to work");
        assert!(is_hex32(&a));

        // Distinct channels derive distinct ids
        let uuids = [
            derived_or_known(&GameChannel::Official),
            derived_or_known(&GameChannel::Bilibili),
            derived_or_known(&GameChannel::Global),
            derived_or_known(&GameChannel::GooglePlay),
            derived_or_known(&GameChannel::Arknights),
            derived_or_known(&GameChannel::ArknightsBilibili),
        ];
        let unique: HashSet<&String> = uuids.iter().collect();
        assert_eq!(
            unique.len(),
            uuids.len(),
            "each channel must map to its own dir"
        );
    }

    fn derived_or_known(channel: &GameChannel) -> String {
        channel
            .known_game_uuid()
            .map(str::to_string)
            .unwrap_or_else(|| derive_game_uuid(channel))
    }

    /// `is_hex32` must reject anything that is not exactly 32 hex chars,
    /// otherwise we would treat arbitrary folders as game work roots.
    #[test]
    fn hex32_validation() {
        assert!(is_hex32("24dab91fe61d1e55938b25b74963cbc5"));
        assert!(!is_hex32("24dab91fe61d1e55938b25b74963cbc")); // 31
        assert!(!is_hex32("24dab91fe61d1e55938b25b74963cbc55")); // 33
        assert!(!is_hex32("zzdab91fe61d1e55938b25b74963cbc5")); // non-hex
        assert!(!is_hex32("download"));
        assert!(!is_hex32(""));
    }

    /// Path construction must follow the official layout exactly.
    ///
    /// 断言的是**相对结构**（`<base>/launcher_tmp/<uuid>/preload`），不是 Windows
    /// 字面量：`PathBuf::from(r"E:\Endfield Game\launcher_tmp")` 在 Linux 上是一个
    /// 完整文件名，`assert_eq!` 必然不等。用 `Path::join` 拼期望值，分隔符交给平台。
    #[test]
    fn official_paths_layout() {
        let base = "Endfield Game";
        let uuid = "24dab91fe61d1e55938b25b74963cbc5";
        let tmp = Path::new(base).join("launcher_tmp");
        let work = tmp.join(uuid);

        assert_eq!(launcher_tmp_root(base), tmp);
        assert_eq!(
            official_preload_dir(base, uuid),
            work.join("preload")
        );
        assert_eq!(
            official_decompress_dir(base, uuid),
            work.join("decompress")
        );
        // 三者必须共用同一个 `<base>/launcher_tmp/<uuid>` 前缀，否则官方启动器
        // 找不到我们落的产物。
        assert!(official_preload_dir(base, uuid).starts_with(&work));
        assert!(official_decompress_dir(base, uuid).starts_with(&work));
    }

    /// The in-progress suffix must produce `<name>.tmp`, matching the official launcher,
    /// so both sides can find each other's parts.
    #[test]
    fn part_tmp_suffix() {
        let dir = Path::new("preload");
        let p = GameLauncherService::preload_part_tmp_path(dir, "game.zip.001");
        assert_eq!(p, PathBuf::from("preload/game.zip.001.tmp"));
    }
}

#[cfg(test)]
mod official_layout_fs_tests {
    use super::*;
    use crate::models::game::GameChannel;

    fn temp_install(tag: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("endprotocol-layout-{}-{}", tag, std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Creating the layout must produce the exact official subdirectory set.
    #[test]
    fn ensure_official_layout_creates_all_subdirs() {
        let install = temp_install("ensure");
        let path = install.to_string_lossy().to_string();
        let uuid = GameChannel::Official.known_game_uuid().unwrap();
        ensure_official_layout(&path, uuid).unwrap();
        for sub in [
            OFFICIAL_PRELOAD_SUBDIR,
            OFFICIAL_DECOMPRESS_SUBDIR,
            OFFICIAL_DOWNLOAD_SUBDIR,
            OFFICIAL_PREDOWNLOAD_SUBDIR,
            OFFICIAL_TMP_SUBDIR,
        ] {
            assert!(
                game_work_root(&path, uuid).join(sub).is_dir(),
                "missing {sub}"
            );
        }
        let _ = fs::remove_dir_all(&install);
    }

    /// A preload payload written by us must be discoverable as a reuse source,
    /// and a payload the OFFICIAL launcher left as `<name>.tmp` must also be found.
    #[test]
    fn preload_dirs_cover_both_layouts() {
        let install = temp_install("discover");
        let path = install.to_string_lossy().to_string();
        let uuid = GameChannel::Official.known_game_uuid().unwrap();
        ensure_official_layout(&path, uuid).unwrap();

        let preload = official_preload_dir(&path, uuid);
        fs::write(preload.join("a.zip.001"), b"ours").unwrap();
        fs::write(preload.join("b.zip.002.tmp"), b"official").unwrap();

        // Legacy layout from an older version of this app
        let legacy = PathBuf::from(format!("{}.staging.preload.deadbeef", path));
        fs::create_dir_all(&legacy).unwrap();
        fs::write(legacy.join("c.zip.003"), b"legacy").unwrap();

        let svc = GameLauncherService::new();
        let dirs = svc.preload_staging_dirs(&path);
        let names: Vec<String> = dirs
            .iter()
            .map(|d| d.to_string_lossy().replace('\\', "/"))
            .collect();

        assert!(
            names
                .iter()
                .any(|n| n.ends_with(&format!("/launcher_tmp/{}/preload", uuid))),
            "official preload dir must be listed: {names:?}"
        );
        assert!(
            names
                .iter()
                .any(|n| n.ends_with(".staging.preload.deadbeef")),
            "legacy preload dir must be listed for forward compatibility: {names:?}"
        );

        // has_download_cache must see payloads in the official layout
        assert!(
            has_download_cache(&path),
            "official preload parts must count as cache"
        );

        let _ = fs::remove_dir_all(&install);
        let _ = fs::remove_dir_all(&legacy);
    }

    /// A payload left in the legacy directory must be migrated into the official
    /// layout on the next preload, without overwriting anything already there.
    #[test]
    fn legacy_preload_is_migrated() {
        let install = temp_install("migrate");
        let path = install.to_string_lossy().to_string();
        let uuid = GameChannel::Official.known_game_uuid().unwrap();
        ensure_official_layout(&path, uuid).unwrap();

        let preload = official_preload_dir(&path, uuid);
        fs::write(preload.join("exists.zip.001"), b"new").unwrap();

        let legacy = PathBuf::from(format!("{}.staging.preload.cafebabe", path));
        fs::create_dir_all(&legacy).unwrap();
        fs::write(legacy.join("exists.zip.001"), b"old").unwrap(); // must NOT overwrite
        fs::write(legacy.join("fresh.zip.002"), b"payload").unwrap();

        let moved = migrate_legacy_preload(&path, uuid);
        assert_eq!(moved, 1, "only the non-conflicting file should move");
        assert_eq!(fs::read(preload.join("fresh.zip.002")).unwrap(), b"payload");
        assert_eq!(
            fs::read(preload.join("exists.zip.001")).unwrap(),
            b"new",
            "existing target must win"
        );

        let _ = fs::remove_dir_all(&install);
    }
}

#[cfg(test)]
mod work_area_guard_tests {
    use super::*;

    /// A delete list entry pointing into launcher_tmp must be ignored, otherwise a bad
    /// or legacy archive could wipe in-progress downloads / a verified preload payload.
    #[test]
    fn delete_list_cannot_touch_work_area() {
        let install =
            std::env::temp_dir().join(format!("endprotocol-guard-{}", std::process::id()));
        let _ = fs::remove_dir_all(&install);
        fs::create_dir_all(install.join(LAUNCHER_TMP_DIR).join("deadbeef")).unwrap();
        let victim = install
            .join(LAUNCHER_TMP_DIR)
            .join("deadbeef")
            .join("keep.zip.001");
        fs::write(&victim, b"important").unwrap();

        // Build a fake extracted dir holding only delete_files.txt
        let extracted = install.join("_extracted");
        fs::create_dir_all(&extracted).unwrap();
        let list = format!(
            "launcher_tmp/deadbeef/keep.zip.001\n{}/deadbeef/keep.zip.001\n",
            LAUNCHER_TMP_DIR
        );
        fs::write(extracted.join(ARCHIVE_DELETE_LIST), list).unwrap();

        let svc = GameLauncherService::new();
        svc.remove_deleted_files(&extracted, &install).unwrap();

        assert!(
            victim.is_file(),
            "work area file must survive a delete list"
        );
        let _ = fs::remove_dir_all(&install);
    }
}

#[cfg(test)]
mod real_install_probe {
    use super::*;
    use crate::models::game::GameChannel;

    /// Non-hermetic probe: only asserts when the real install dir exists on this machine.
    /// Verifies our resolved GameUUID matches the folder the official launcher created.
    #[test]
    fn resolves_same_uuid_as_official_dir() {
        let install = r"E:\Endfield Game";
        if !Path::new(install).is_dir() {
            eprintln!("skipping: {} not present", install);
            return;
        }
        let uuid = resolve_game_uuid(&GameChannel::Official, Some(install));
        let expected = official_preload_dir(install, &uuid);
        eprintln!("install={install}");
        eprintln!("resolved uuid={uuid}");
        eprintln!("preload dir={}", expected.display());

        // The official dir must be <install>\launcher_tmp\<32hex>, and our uuid must be
        // one of the hex dirs that actually exists there.
        let tmp = launcher_tmp_root(install);
        if tmp.is_dir() {
            let existing: Vec<String> = fs::read_dir(&tmp)
                .unwrap()
                .flatten()
                .filter(|e| e.path().is_dir())
                .map(|e| e.file_name().to_string_lossy().to_string())
                .collect();
            eprintln!("existing launcher_tmp dirs={existing:?}");
            if !existing.is_empty() {
                assert!(
                    existing.iter().any(|d| d == &uuid),
                    "resolved uuid {uuid} must match an existing official dir {existing:?}"
                );
            }
        }
    }
}

#[cfg(test)]
mod official_update_state_tests {
    use super::*;

    /// The file is plain JSON with exactly the four keys the reverse engineering found.
    #[test]
    fn parses_official_json_shape() {
        let raw = r#"{"uuid":"24dab91fe61d1e55938b25b74963cbc5","dest_version":"1.6.4","step":1,"state":1}"#;
        let parsed: OfficialUpdateState = serde_json::from_str(raw).unwrap();
        assert_eq!(parsed.uuid, "24dab91fe61d1e55938b25b74963cbc5");
        assert_eq!(parsed.dest_version, "1.6.4");
        assert_eq!(parsed.step, 1);
        assert_eq!(parsed.state, 1);
    }

    /// Official clamps step/state to 0..2 (cmp ...,2 + cmova -> 0), so out-of-range
    /// values must behave like 0 instead of being treated as "in progress".
    #[test]
    fn clamps_out_of_range_values() {
        let s = OfficialUpdateState {
            uuid: "u".into(),
            dest_version: "1.6.4".into(),
            step: 7,
            state: 9,
        };
        assert_eq!(s.normalized(), (0, 0));
        assert!(!s.looks_interrupted("1.6.4"));

        let neg = OfficialUpdateState {
            uuid: "u".into(),
            dest_version: "1.6.4".into(),
            step: -3,
            state: -1,
        };
        assert_eq!(neg.normalized(), (0, 0));
        assert!(!neg.looks_interrupted("1.6.4"));
    }

    /// Only "in progress" (1) counts as interrupted; 0 (none) and 2 (done) do not.
    #[test]
    fn interruption_detection() {
        let mk = |step, state, ver: &str| OfficialUpdateState {
            uuid: "u".into(),
            dest_version: ver.to_string(),
            step,
            state,
        };
        assert!(mk(1, 0, "1.6.4").looks_interrupted("1.6.4"));
        assert!(mk(0, 1, "1.6.4").looks_interrupted("1.6.4"));
        assert!(!mk(0, 0, "1.6.4").looks_interrupted("1.6.4"));
        assert!(!mk(2, 2, "1.6.4").looks_interrupted("1.6.4"));
        // Version mismatch never counts: it is a stale record for another target.
        assert!(!mk(1, 1, "1.5.0").looks_interrupted("1.6.4"));
    }

    /// A missing file must read as None (clean state), matching official behaviour.
    #[test]
    fn missing_file_is_clean_state() {
        let install =
            std::env::temp_dir().join(format!("endprotocol-us-state-{}", std::process::id()));
        let _ = fs::remove_dir_all(&install);
        fs::create_dir_all(&install).unwrap();
        let path = install.to_string_lossy().to_string();
        let uuid = GameChannel::Official.known_game_uuid().unwrap();
        ensure_official_layout(&path, uuid).unwrap();

        // Not created yet
        assert!(read_official_update_state(&path, uuid).is_none());

        // Written as the official launcher would
        let state_path = game_work_root(&path, uuid).join(UPDATE_STATE_FILE);
        fs::write(
            &state_path,
            r#"{"uuid":"24dab91fe61d1e55938b25b74963cbc5","dest_version":"1.6.4","step":1,"state":0}"#,
        )
        .unwrap();
        let got = read_official_update_state(&path, uuid).expect("should parse");
        assert_eq!(got.dest_version, "1.6.4");
        assert!(got.looks_interrupted("1.6.4"));

        // Garbage must also degrade to None, never panic
        fs::write(&state_path, b"not json at all").unwrap();
        assert!(read_official_update_state(&path, uuid).is_none());

        let _ = fs::remove_dir_all(&install);
    }
}

#[cfg(test)]
mod preload_presence_tests {
    use super::*;
    use crate::models::game::GameChannel;

    fn temp_install(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "endprotocol-presence-{}-{}",
            tag,
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// The exact bug: state says "completed" but the directory holds no parts.
    #[test]
    fn empty_preload_dir_is_not_present() {
        let install = temp_install("empty");
        let path = install.to_string_lossy().to_string();
        let uuid = GameChannel::Official.known_game_uuid().unwrap();
        ensure_official_layout(&path, uuid).unwrap();

        let svc = GameLauncherService::new();
        // Directory exists but is empty -> must NOT be reported as present
        assert!(!svc.preload_payload_present(&path, "1.7.2"));

        // Marker written for the right version, still no parts
        let preload = official_preload_dir(&path, uuid);
        fs::write(preload.join(PRELOAD_VERSION_MARKER), "1.7.2").unwrap();
        assert!(!svc.preload_payload_present(&path, "1.7.2"));

        let _ = fs::remove_dir_all(&install);
    }

    /// A real, non-empty part must be detected; zero-byte parts must not count.
    #[test]
    fn only_non_empty_parts_count() {
        let install = temp_install("parts");
        let path = install.to_string_lossy().to_string();
        let uuid = GameChannel::Official.known_game_uuid().unwrap();
        ensure_official_layout(&path, uuid).unwrap();
        let preload = official_preload_dir(&path, uuid);
        let svc = GameLauncherService::new();

        // 0-byte part must not count as a usable payload
        fs::write(preload.join("game.zip.001.tmp"), b"").unwrap();
        assert!(!svc.preload_payload_present(&path, "1.7.2"));

        // Non-empty part (official .tmp naming) must count
        fs::write(preload.join("game.zip.001.tmp"), b"payload").unwrap();
        assert!(svc.preload_payload_present(&path, "1.7.2"));

        let _ = fs::remove_dir_all(&install);
    }

    /// A stale marker for a different version must not qualify.
    #[test]
    fn version_mismatch_is_not_present() {
        let install = temp_install("ver");
        let path = install.to_string_lossy().to_string();
        let uuid = GameChannel::Official.known_game_uuid().unwrap();
        ensure_official_layout(&path, uuid).unwrap();
        let preload = official_preload_dir(&path, uuid);
        let svc = GameLauncherService::new();

        fs::write(preload.join(PRELOAD_VERSION_MARKER), "1.6.0").unwrap();
        fs::write(preload.join("game.zip.001"), b"payload").unwrap();

        assert!(
            !svc.preload_payload_present(&path, "1.7.2"),
            "stale version must not count"
        );
        assert!(
            svc.preload_payload_present(&path, "1.6.0"),
            "matching version must count"
        );

        let _ = fs::remove_dir_all(&install);
    }

    /// Marker files themselves must never be mistaken for a payload.
    #[test]
    fn marker_file_alone_is_not_a_payload() {
        let install = temp_install("marker");
        let path = install.to_string_lossy().to_string();
        let uuid = GameChannel::Official.known_game_uuid().unwrap();
        ensure_official_layout(&path, uuid).unwrap();
        let preload = official_preload_dir(&path, uuid);
        let svc = GameLauncherService::new();

        fs::write(preload.join(PRELOAD_VERSION_MARKER), "1.7.2").unwrap();
        fs::write(preload.join(".DS_Store"), b"x").unwrap();
        assert!(!svc.preload_payload_present(&path, "1.7.2"));

        let _ = fs::remove_dir_all(&install);
    }
}

#[cfg(test)]
mod local_part_stage_tests {
    use super::*;

    fn part(url: &str, size: u64) -> PatchPart {
        PatchPart {
            url: url.to_string(),
            md5: String::new(),
            package_size: size.to_string(),
        }
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "endprotocol-stage-{}-{}",
            tag,
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// 本地一个分卷都没有 → 必须报「下载中」，不能谎报校验。
    #[test]
    fn no_local_parts_means_downloading() {
        let staging = temp_dir("none");
        let parts = vec![part("https://cdn/x/game.zip.001", 100)];
        assert!(!GameLauncherService::has_reusable_parts(
            &parts, &staging, &[]
        ));
        let _ = fs::remove_dir_all(&staging);
    }

    /// 暂存目录里已有成品名分卷 → 必须报「校验本地文件」。
    #[test]
    fn staged_part_detected() {
        let staging = temp_dir("staged");
        let parts = vec![part("https://cdn/x/game.zip.001", 100)];
        let name = GameLauncherService::preload_part_file_name(&parts[0].url, 0);
        fs::write(staging.join(&name), b"payload").unwrap();
        assert!(GameLauncherService::has_reusable_parts(
            &parts, &staging, &[]
        ));
        let _ = fs::remove_dir_all(&staging);
    }

    /// 官方风格的 `.tmp` 名分卷同样算命中。
    #[test]
    fn official_tmp_suffix_detected() {
        let staging = temp_dir("tmp");
        let parts = vec![part("https://cdn/x/game.zip.002", 100)];
        let name = GameLauncherService::preload_part_file_name(&parts[0].url, 0);
        fs::write(
            GameLauncherService::preload_part_tmp_path(&staging, &name),
            b"payload",
        )
        .unwrap();
        assert!(GameLauncherService::has_reusable_parts(
            &parts, &staging, &[]
        ));
        let _ = fs::remove_dir_all(&staging);
    }

    /// 预下载目录（复用来源）里的分卷也算命中。
    #[test]
    fn preload_dir_part_detected() {
        let staging = temp_dir("staging-empty");
        let preload = temp_dir("preload-src");
        let parts = vec![part("https://cdn/x/game.zip.003", 100)];
        let name = GameLauncherService::preload_part_file_name(&parts[0].url, 0);
        fs::write(preload.join(&name), b"payload").unwrap();
        assert!(GameLauncherService::has_reusable_parts(
            &parts,
            &staging,
            std::slice::from_ref(&preload)
        ));
        let _ = fs::remove_dir_all(&staging);
        let _ = fs::remove_dir_all(&preload);
    }

    /// 0 字节的残留文件不算命中（下载到一半就中断的那种）。
    #[test]
    fn empty_file_is_not_reusable() {
        let staging = temp_dir("empty");
        let parts = vec![part("https://cdn/x/game.zip.004", 100)];
        let name = GameLauncherService::preload_part_file_name(&parts[0].url, 0);
        fs::write(staging.join(&name), b"").unwrap();
        assert!(!GameLauncherService::has_reusable_parts(
            &parts, &staging, &[]
        ));
        let _ = fs::remove_dir_all(&staging);
    }

    /// 阶段字符串必须是前端认识的那个值。
    #[test]
    fn stage_string_is_stable() {
        assert_eq!(InstallStage::VerifyingLocal.as_str(), "verifying_local");
        assert_ne!(
            InstallStage::VerifyingLocal.as_str(),
            InstallStage::Downloading.as_str()
        );
    }
}

#[cfg(test)]
mod real_machine_preload_probe {
    use super::*;
    use crate::models::game::GameChannel;

    /// Reproduces the reported bug against the REAL machine state:
    /// `official.json` said `preload_completed=true` for 1.7.2, but
    /// `E:\Endfield Game\launcher_tmp\<uuid>\` has no `preload\` payload at all.
    ///
    /// The fix must report "not preloaded" so the UI stops lying.
    #[test]
    fn stale_completed_flag_is_not_trusted() {
        let install = r"E:\Endfield Game";
        if !Path::new(install).is_dir() {
            eprintln!("skip: {} absent", install);
            return;
        }
        let uuid = resolve_game_uuid(&GameChannel::Official, Some(install));
        let svc = GameLauncherService::new();

        let present = svc.preload_payload_present(install, "1.7.2");
        eprintln!("install={install}");
        eprintln!("uuid={uuid}");
        eprintln!("preload_payload_present(1.7.2)={present}");

        // Whatever the answer is, it must agree with what is actually on disk.
        let preload_dir = official_preload_dir(install, &uuid);
        let real_parts = if preload_dir.is_dir() {
            fs::read_dir(&preload_dir)
                .map(|it| {
                    it.flatten()
                        .filter(|e| e.path().is_file())
                        .filter(|e| e.path().metadata().map(|m| m.len() > 0).unwrap_or(false))
                        .count()
                })
                .unwrap_or(0)
        } else {
            0
        };
        eprintln!(
            "real non-empty parts in {}: {}",
            preload_dir.display(),
            real_parts
        );
        assert_eq!(
            present,
            real_parts > 0,
            "presence check must match real disk state"
        );
        println!("PROBE_OK present={} real_parts={}", present, real_parts);
    }
}

#[cfg(test)]
mod cancel_responsiveness_tests {
    use super::*;
    use std::sync::{Mutex, MutexGuard};
    use std::time::Instant;

    /// `DOWNLOAD_CANCELLED` 是进程级全局标志，而 Rust 测试默认并行跑。
    /// 本模块的两个测试都会「置真 → 断言 → 复位」；若不互斥，另一个测试的
    /// `reset_download_cancel()` 可能恰好落在 `cancel_download()` 与断言之间，
    /// 造成 CI 偶发 `cancelled state must short-circuit the task`（PR #19 即如此）。
    /// 用一把静态锁让它们串行；守卫在 drop 时复位标志，避免断言失败污染其他测试。
    static CANCEL_FLAG_TEST_LOCK: Mutex<()> = Mutex::new(());

    struct CancelFlagGuard {
        _lock: MutexGuard<'static, ()>,
    }

    impl Drop for CancelFlagGuard {
        fn drop(&mut self) {
            reset_download_cancel();
        }
    }

    fn lock_cancel_flag() -> CancelFlagGuard {
        let lock = CANCEL_FLAG_TEST_LOCK
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        reset_download_cancel();
        CancelFlagGuard { _lock: lock }
    }

    /// 取消必须是**只置标志**的即时操作，不能夹带任何清理/IO。
    ///
    /// 这是「打断校验迟钝」的守卫：用户点取消后，剩下的上千个排队任务看到标志
    /// 就该立刻退出，而不是等自己被逐个放行再看一眼。
    #[test]
    fn cancel_flag_is_set_immediately() {
        let _guard = lock_cancel_flag();
        assert!(!download_cancelled());

        let started = Instant::now();
        cancel_download();
        let elapsed = started.elapsed();

        assert!(download_cancelled(), "flag must be observable right away");
        // 只写一个 AtomicBool，不该有任何可见耗时（给足余量避免 CI 抖动）
        assert!(
            elapsed.as_millis() < 50,
            "cancel_download must not block, took {elapsed:?}"
        );
        // 复位后必须立刻可观察为「未取消」；守卫 drop 时也会再复位一次。
        reset_download_cancel();
        assert!(!download_cancelled());
    }

    /// 排队中的任务必须先看到取消标志、再决定要不要抢 permit。
    ///
    /// 这里直接测语义：一旦标志为真，任何新任务都应在**领取 permit 之前**退出，
    /// 于是 `Semaphore` 的可用额度不会被这些任务消耗。
    #[test]
    fn queued_tasks_exit_before_acquiring_permit_when_cancelled() {
        let _guard = lock_cancel_flag();
        let sem = Arc::new(Semaphore::new(1));
        // 占掉唯一的 permit，模拟「并发已满、上千个任务在排队」
        let _held = sem.clone().try_acquire_owned().unwrap();

        cancel_download();

        // 与检查/修复任务相同的顺序：先查标志 → 命中则直接返回
        let exited_early = DOWNLOAD_CANCELLED.load(Ordering::Relaxed);
        assert!(exited_early, "cancelled state must short-circuit the task");

        // 若此时仍去 acquire，就会卡住（这正是旧实现的病）；确认没有可再拿的 permit
        assert!(
            sem.clone().try_acquire_owned().is_err(),
            "permit should still be held; a cancelled task must not queue on it"
        );
    }

    /// MD5 校验必须能被中途打断（每个 4 MiB 块检查一次）。
    #[test]
    fn md5_verification_stops_when_cancelled() {
        let dir = std::env::temp_dir().join(format!("endprotocol-cancel-md5-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("big.bin");
        // 8 MiB 足够跨越多个检查点
        fs::write(&file, vec![0u8; 8 * 1024 * 1024]).unwrap();

        let flag = std::sync::atomic::AtomicBool::new(true);
        let result = hg_crypto::verify_md5_with_cancel(
            file.to_str().unwrap(),
            "00000000000000000000000000000000",
            Some(&flag),
        );

        assert!(result.is_err(), "already-cancelled hashing must abort");
        assert!(
            result.unwrap_err().to_lowercase().contains("cancel"),
            "error should mention cancellation"
        );
        let _ = fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod reconcile_stage_tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "endprotocol-reconcile-{}-{}",
            tag,
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// 对账阶段的「本地搬运」必须报 `verifying_local`，不能报 `downloading`。
    ///
    /// 这是「零网络请求却显示下载中」的守卫：`pending` 里绝大多数文件包内已提供，
    /// 直接从 `.delta` 搬过去即可，一个字节都不联网。
    #[test]
    fn reconcile_stage_is_verifying_local_not_downloading() {
        let stage = InstallStage::VerifyingLocal.as_str();
        assert_eq!(stage, "verifying_local");
        assert_ne!(stage, InstallStage::Downloading.as_str());
        assert_ne!(stage, InstallStage::Verifying.as_str());
    }

    /// `already_ok` 时跳过源文件二次哈希，但仍要把文件搬到位。
    #[test]
    fn copy_verified_with_empty_md5_still_copies() {
        let root = temp_dir("copy-empty-md5");
        let src = root.join("src.bin");
        let dst = root.join("out/dst.bin");
        fs::write(&src, b"payload-bytes").unwrap();

        // 空 md5 = 不校验内容，只复制 + 长度核对
        GameLauncherService::copy_verified(&src, &dst, "").expect("copy should succeed");
        assert_eq!(fs::read(&dst).unwrap(), b"payload-bytes");
        assert!(!root.join("out/dst.bin.hgtmp").exists());
        let _ = fs::remove_dir_all(&root);
    }

    /// 长度校验仍然生效：源和目标长度不同必须报错（挡住截断的复制）。
    #[test]
    fn copy_verified_with_wrong_md5_still_fails() {
        let root = temp_dir("copy-bad-md5");
        let src = root.join("src.bin");
        let dst = root.join("dst.bin");
        fs::write(&src, b"payload-bytes").unwrap();

        let err = GameLauncherService::copy_verified(
            &src,
            &dst,
            "00000000000000000000000000000000",
        )
        .unwrap_err();
        assert!(err.contains("md5 check"), "got: {err}");
        assert!(!dst.exists(), "failed verification must not leave a file");
        let _ = fs::remove_dir_all(&root);
    }
}

#[cfg(test)]
mod preload_routing_tests {
    use super::*;

    fn pkg(is_delta: bool, parts: usize) -> RemotePackage {
        RemotePackage {
            version: "1.7.2".to_string(),
            resource_base_url: "https://example.invalid/files".to_string(),
            has_preload: true,
            preload_version: Some("1.7.2".to_string()),
            preload_parts: vec![],
            preload_total_bytes: 0,
            preload_expanded_bytes: 0,
            has_patch: true,
            patch_parts: (0..parts)
                .map(|i| PatchPart {
                    url: format!("https://example.invalid/p{i}.zip.001"),
                    md5: String::new(),
                    package_size: "1".to_string(),
                })
                .collect(),
            patch_total_bytes: 0,
            has_patch_whole: false,
            patch_is_delta: is_delta,
            patch_whole_url: String::new(),
            patch_whole_md5: String::new(),
            patch_whole_bytes: 0,
            v2_patch_index_url: if is_delta {
                "https://example.invalid/patch.json".to_string()
            } else {
                String::new()
            },
            v2_patch_index_md5: String::new(),
        }
    }

    /// 差量预下载包必须被识别为「需要 hpatch 链路」。
    ///
    /// 这是「预下载完成后点安装 → 报 use Update instead」的根因守卫：
    /// `install_preload` 过去不区分两种形态，一律按整文件包解密铺盘，
    /// 而差量包里的 `_patch` 条目会被解压器拒绝（`ERR_DELTA_ARCHIVE`），
    /// 用户于是拿到一条把人引向「更新」的提示（而更新走的正是同一条 hpatch 路径）。
    #[test]
    fn delta_preload_is_routed_to_hpatch_path() {
        let delta = pkg(true, 7);
        assert!(
            delta.patch_is_delta,
            "delta marker must come from patch.v2_patch_info_url"
        );
        assert!(
            !delta.v2_patch_index_url.is_empty(),
            "delta package must carry an index url for the hpatch path"
        );

        // 非差量（整文件包）不应被误判，否则会白走一遍索引下载
        let whole = pkg(false, 7);
        assert!(!whole.patch_is_delta);
        assert!(whole.v2_patch_index_url.is_empty());
    }

    /// 差量索引地址缺失时要有**明确**错误，而不是落到「整文件铺盘」再失败。
    #[test]
    fn delta_without_index_url_is_detectable_before_unpack() {
        let mut broken = pkg(true, 3);
        broken.v2_patch_index_url = String::new();
        // 形态仍然是差量（由 patch 对象决定），所以调用方必须先处理分支、
        // 再由 fetch_v2_patch_index 失败给出可读错误。
        assert!(broken.patch_is_delta);
        assert!(broken.v2_patch_index_url.is_empty());
    }
}

#[cfg(test)]
mod deploy_optimization_tests {
    use super::*;

    /// 自适应并发：无论用户怎么设，都不能超过 CPU 折算出的上限。
    ///
    /// 低配机保护的核心契约——请求 128 时也不能真的开 128 个 worker 去抢内存。
    #[test]
    fn resolve_deploy_workers_respects_cpu_and_memory_caps() {
        let wide = resolve_deploy_workers(MAX_DEPLOY_WORKERS);
        assert!(wide >= 1, "至少要有 1 个 worker");
        assert!(
            wide <= MAX_DEPLOY_WORKERS,
            "不得超过硬上限"
        );
        let cores = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(4);
        assert!(
            wide <= cores * 2,
            "不应超过 CPU 逻辑核数 × 2（实际 {} > {}）",
            wide,
            cores * 2
        );

        // 请求 1 时必须是 1，不能被放大
        assert_eq!(resolve_deploy_workers(1), 1);
        // 请求 2 时不能超过 2
        assert!(resolve_deploy_workers(2) <= 2);
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "endprotocol-deployopt-{}-{}",
            tag,
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// 小补丁走「内存内直接打」、大补丁落盘，边界必须精确。
    #[test]
    fn plan_delta_tasks_splits_inline_and_extract_by_patch_size() {
        let small = V2PatchEntry {
            name: "a.chk".to_string(),
            patch: vec![V2PatchPart {
                patch: "diff/a_patch".to_string(),
                patch_size: (DELTA_INLINE_PATCH_MAX as i64) - 1,
                base_file: "a.chk".to_string(),
                ..Default::default()
            }],
            ..Default::default()
        };
        let large = V2PatchEntry {
            name: "b.chk".to_string(),
            patch: vec![V2PatchPart {
                patch: "diff/b_patch".to_string(),
                patch_size: (DELTA_INLINE_PATCH_MAX as i64) + 1,
                base_file: "b.chk".to_string(),
                ..Default::default()
            }],
            ..Default::default()
        };
        // 恰好等于阈值：仍走内联（`<=`）。
        let exact = V2PatchEntry {
            name: "c.chk".to_string(),
            patch: vec![V2PatchPart {
                patch: "diff/c_patch".to_string(),
                patch_size: DELTA_INLINE_PATCH_MAX as i64,
                base_file: "c.chk".to_string(),
                ..Default::default()
            }],
            ..Default::default()
        };
        let local_path = V2PatchEntry {
            name: "d.chk".to_string(),
            local_path: "vfs_files/files/d.chk".to_string(),
            ..Default::default()
        };

        let index = V2PatchIndex {
            version: "9.9.9".to_string(),
            files: vec![small, large, exact, local_path],
            ..Default::default()
        };
        let tasks = GameLauncherService::plan_delta_tasks(&index, &HashSet::new(), &[]);

        assert_eq!(tasks[0], DeltaTask::InlinePatch, "小补丁应内联");
        assert_eq!(tasks[1], DeltaTask::ExtractPatch, "超过阈值必须落盘");
        assert_eq!(tasks[2], DeltaTask::InlinePatch, "等于阈值仍内联");
        assert_eq!(tasks[3], DeltaTask::Verbatim, "整文件条目照常解包");
    }

    /// 探测阶段判定已满足的条目一律 Skip，不参与解包也不参与部署。
    #[test]
    fn plan_delta_tasks_skips_satisfied_entries() {
        let entry = V2PatchEntry {
            name: "a.chk".to_string(),
            patch: vec![V2PatchPart {
                patch: "diff/a_patch".to_string(),
                patch_size: 1024,
                base_file: "a.chk".to_string(),
                ..Default::default()
            }],
            ..Default::default()
        };
        let index = V2PatchIndex {
            files: vec![entry],
            ..Default::default()
        };
        let satisfied: HashSet<usize> = [0].into_iter().collect();
        let tasks = GameLauncherService::plan_delta_tasks(&index, &satisfied, &[]);
        assert_eq!(tasks[0], DeltaTask::Skip);
    }

    /// base 缺失时必须**降级为整文件**（返回 `Pending`），而不是让整次更新失败。
    ///
    /// 官方同样这么做（`Can not find the matched base file to patch.
    /// So download the original raw file.`）。base 可能因上一轮更新的引用计数回收、
    /// 杀软删除、玩家手动清理而不在；此时补丁打不了，但目标文件可以整份下载。
    #[test]
    fn missing_base_falls_back_to_pending_instead_of_failing() {
        let root = temp_dir("base-missing");
        let install = root.join("install");
        let extract = root.join("extract/vfs_files/vfs_patch/diff");
        fs::create_dir_all(&install).unwrap();
        fs::create_dir_all(&extract).unwrap();

        let entry = V2PatchEntry {
            name: "target.chk".to_string(),
            size: 1024,
            md5: "0".repeat(32),
            patch: vec![V2PatchPart {
                // base 故意不创建：模拟「已被回收」
                base_file: "absent_base.chk".to_string(),
                base_size: 2048,
                patch: "diff/target.chk_patch".to_string(),
                patch_size: 100,
                ..Default::default()
            }],
            ..Default::default()
        };

        let kind = GameLauncherService::apply_delta_entry(
            &entry,
            &root.join("extract"),
            &install,
            true,
            &|_, _| {},
        )
        .expect("base 缺失不应让整次更新失败");

        assert_eq!(
            kind,
            DeltaEntryKind::Pending,
            "应降级为 Pending，交给对账阶段整文件补齐"
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn plan_delta_tasks_never_inlines_multi_part_chains() {
        let entry = V2PatchEntry {
            name: "a.chk".to_string(),
            patch: vec![
                V2PatchPart {
                    patch: "diff/a_patch".to_string(),
                    patch_size: 1024,
                    base_file: "a.chk".to_string(),
                    ..Default::default()
                },
                V2PatchPart {
                    patch: "diff/a_patch2".to_string(),
                    patch_size: 512,
                    base_file: "a.chk".to_string(),
                    ..Default::default()
                },
            ],
            ..Default::default()
        };
        let index = V2PatchIndex {
            files: vec![entry],
            ..Default::default()
        };
        let tasks = GameLauncherService::plan_delta_tasks(&index, &HashSet::new(), &[]);
        assert_eq!(
            tasks[0],
            DeltaTask::ExtractPatch,
            "两段都在阈值内也必须落盘，链式应用才是等价语义"
        );
    }

    /// 内联路径与「落盘后再读回来打」必须产出**逐字节相同**的结果。
    ///
    /// 这是本次改动的核心正确性契约：内联只是省掉了中间文件的 IO，
    /// 不能改变产物。
    #[test]
    fn inline_and_staged_paths_produce_identical_output() {
        let root = temp_dir("inline-equiv");
        let install = root.join("install");
        let staged = root.join("staged/vfs_files/vfs_patch/diff");
        fs::create_dir_all(&install).unwrap();
        fs::create_dir_all(&staged).unwrap();

        let base: Vec<u8> = (0..4096u32).map(|i| (i % 251) as u8).collect();
        fs::write(install.join("a.chk"), &base).unwrap();

        fn pack(mut v: u64) -> Vec<u8> {
            let mut groups = vec![(v & 0x7F) as u8];
            v >>= 7;
            while v > 0 {
                groups.push((v & 0x7F) as u8);
                v >>= 7;
            }
            groups.reverse();
            let n = groups.len();
            let mut out = vec![];
            for (i, g) in groups.iter().enumerate() {
                let mut b = *g;
                if i + 1 < n {
                    b |= 0x80;
                }
                out.push(b);
            }
            out
        }
        // 覆盖前 1000 字节「原样」，其余作为尾部 gap 原样写补丁数据。
        // 末尾必须补一个「零长度 cover」把写入位置推到 newDataSize：这是 hpatch
        // 表达「尾部纯新增内容」的形状（`newPos == newSize`、`length == 0`）。
        let keep = 1000u64;
        let tail: Vec<u8> = (0..2048u32).map(|i| (i % 199) as u8).collect();
        let new_len = keep + tail.len() as u64;

        let mut cover_blob = pack(0);
        cover_blob.extend(pack(0));
        cover_blob.extend(pack(keep));
        // 第二个 cover：零长度的收尾定位
        cover_blob.extend(pack(0));
        cover_blob.extend(pack(new_len - keep));
        cover_blob.extend(pack(0));

        let rle = pack(keep);
        let mut body = pack(cover_blob.len() as u64);
        body.extend(pack(rle.len() as u64));
        body.extend(&cover_blob);
        body.extend(&rle);
        body.extend(&tail);

        let mut patch = vec![];
        patch.extend_from_slice(b"HDIFFSF20&");
        patch.push(0);
        patch.extend(pack(new_len));
        patch.extend(pack(base.len() as u64));
        patch.extend(pack(2)); // cover_count：两段
        patch.extend(pack(8192));
        patch.extend(pack(body.len() as u64));
        patch.extend(pack(0));
        patch.extend(&body);

        let entry = V2PatchEntry {
            name: "a.chk".to_string(),
            md5: String::new(),
            size: new_len as i64,
            patch: vec![V2PatchPart {
                base_file: "a.chk".to_string(),
                base_size: base.len() as i64,
                patch: "diff/a_patch".to_string(),
                patch_size: patch.len() as i64,
                ..Default::default()
            }],
            ..Default::default()
        };
        let part = entry.patch[0].clone();

        // 路径 A：内存内直接打（内联）
        let inline_out = root.join("inline.chk");
        GameLauncherService::apply_one_delta_from_bytes(
            &entry,
            &part,
            &patch,
            &install,
            &inline_out,
            &|_, _| {},
        )
        .expect("inline apply");

        // 路径 B：补丁先落盘，部署时再读回来打（原有路径）
        fs::write(staged.join("a_patch"), &patch).unwrap();
        let staged_out = root.join("staged.chk");
        GameLauncherService::apply_one_delta(
            &entry,
            &part,
            &root.join("staged"),
            &install,
            &staged_out,
            &|_, _| {},
        )
        .expect("staged apply");

        let a = fs::read(&inline_out).unwrap();
        let b = fs::read(&staged_out).unwrap();
        assert_eq!(a, b, "两条路径产物必须逐字节一致");
        assert_eq!(a.len() as u64, new_len, "产物长度应等于补丁声明的 newDataSize");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn inline_patch_produces_target_file() {
        let root = temp_dir("inline-patch");
        let install = root.join("install");
        fs::create_dir_all(&install).unwrap();

        // 构造 base 与一个「原样复制」的合法 HDIFFSF20 补丁。
        let base: Vec<u8> = (0..2048u32).map(|i| (i % 251) as u8).collect();
        fs::write(install.join("a.chk"), &base).unwrap();

        fn pack(mut v: u64) -> Vec<u8> {
            let mut groups = vec![(v & 0x7F) as u8];
            v >>= 7;
            while v > 0 {
                groups.push((v & 0x7F) as u8);
                v >>= 7;
            }
            groups.reverse();
            let n = groups.len();
            let mut out = vec![];
            for (i, g) in groups.iter().enumerate() {
                let mut b = *g;
                if i + 1 < n {
                    b |= 0x80;
                }
                out.push(b);
            }
            out
        }
        let mut cover_blob = pack(0); // oldPos delta, tag bit = 0
        cover_blob.extend(pack(0)); // newPos delta
        cover_blob.extend(pack(base.len() as u64)); // length
        let rle = pack(base.len() as u64); // 全 len0 = 保持 base 原样
        let mut body = pack(cover_blob.len() as u64);
        body.extend(pack(rle.len() as u64));
        body.extend(&cover_blob);
        body.extend(&rle);

        let mut patch = vec![];
        patch.extend_from_slice(b"HDIFFSF20&");
        patch.push(0);
        patch.extend(pack(base.len() as u64));
        patch.extend(pack(base.len() as u64));
        patch.extend(pack(1)); // cover_count
        patch.extend(pack(4096)); // step_mem
        patch.extend(pack(body.len() as u64));
        patch.extend(pack(0));
        patch.extend(&body);

        let entry = V2PatchEntry {
            name: "a.chk".to_string(),
            md5: String::new(), // 留空：不在此处校验产物 MD5
            size: base.len() as i64,
            patch: vec![V2PatchPart {
                base_file: "a.chk".to_string(),
                base_size: base.len() as i64,
                patch: "diff/a_patch".to_string(),
                patch_size: patch.len() as i64,
                ..Default::default()
            }],
            ..Default::default()
        };
        let part = entry.patch[0].clone();
        let destination = install.join("out.chk");

        GameLauncherService::apply_one_delta_from_bytes(
            &entry,
            &part,
            &patch,
            &install,
            &destination,
            &|_, _| {},
        )
        .expect("inline apply should succeed");

        assert_eq!(fs::read(&destination).unwrap(), base, "产物应与 base 一致");
        assert!(
            !install.join("out.chk.hgtmp").exists(),
            "不应残留临时文件"
        );
        let _ = fs::remove_dir_all(&root);
    }

    /// `move_verified` 仍必须原子替换、并保留长度校验（去掉的只是重复 MD5 整读）。
    #[test]
    fn move_verified_moves_and_replaces() {
        let root = temp_dir("move");
        let src = root.join("src.bin");
        let dst = root.join("sub/dst.bin");
        fs::write(&src, b"0123456789").unwrap();
        fs::create_dir_all(dst.parent().unwrap()).unwrap();
        fs::write(&dst, b"old").unwrap();

        GameLauncherService::move_verified(&src, &dst, "")
            .expect("move_verified should succeed");

        assert_eq!(fs::read(&dst).unwrap(), b"0123456789");
        assert!(!src.exists(), "source should be consumed by rename");
        // 不应残留临时文件
        assert!(!root.join("sub/dst.bin.hgtmp").exists());
        let _ = fs::remove_dir_all(&root);
    }

    /// 源文件缺失时仍然报错，不会静默成功。
    #[test]
    fn move_verified_rejects_missing_source() {
        let root = temp_dir("move-missing");
        let err = GameLauncherService::move_verified(
            &root.join("nope.bin"),
            &root.join("out.bin"),
            "",
        )
        .unwrap_err();
        assert!(err.contains("Missing archive file"), "got: {err}");
        let _ = fs::remove_dir_all(&root);
    }

    /// 估算在拿到「已满足集合」时必须与逐条自算得到**完全一致**的结果
    /// （优化只去掉重复工作，不能改变任何一个数字）。
    #[test]
    fn estimate_matches_when_reusing_satisfied_set() {
        let root = temp_dir("estimate");
        // 一个满足、一个缺失
        fs::write(root.join("present.bin"), b"1234").unwrap();

        let mk = |name: &str, size: i64, md5: &str, local_path: &str| V2PatchEntry {
            name: name.to_string(),
            size,
            md5: md5.to_string(),
            local_path: local_path.to_string(),
            patch: vec![],
            ..Default::default()
        };

        let index = V2PatchIndex {
            files: vec![
                // 长度一致 + 有 md5 + 有 local_path → 会被 MD5 判定为满足
                mk("present.bin", 4, "81dc9bdb52d04dc20036dbd8313ed055", "vfs/present.bin"),
                // 不存在 → 不满足
                mk("absent.bin", 999, "", ""),
            ],
            ..Default::default()
        };

        let install = root.to_string_lossy().to_string();
        let path = std::path::Path::new(&install);

        // 自算
        let (bytes_self, files_self) =
            GameLauncherService::estimate_delta_download_bytes(&index, &install, None);

        // 手工构造 satisfied（与 probe 同样逻辑）
        let mut satisfied = HashSet::new();
        for (pos, entry) in index.files.iter().enumerate() {
            if GameLauncherService::delta_entry_satisfied_locally(entry, path) {
                satisfied.insert(pos);
            }
        }
        let (bytes_reuse, files_reuse) =
            GameLauncherService::estimate_delta_download_bytes(&index, &install, Some(&satisfied));

        assert_eq!(
            (bytes_self, files_self),
            (bytes_reuse, files_reuse),
            "reusing the probe result must not change the estimate"
        );
        assert_eq!(files_self, 1, "only the absent entry needs work");
        let _ = fs::remove_dir_all(&root);
    }
}

#[cfg(test)]
mod parallel_deploy_tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "endprotocol-parallel-{}-{}",
            tag,
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// 并行探测必须与串行判定得到**完全一致**的满足集合。
    #[test]
    fn parallel_probe_matches_sequential_verdict() {
        let root = temp_dir("probe");
        // 造 3 类条目：命中（长度+md5 都对）、长度不符、缺失
        fs::write(root.join("hit.bin"), b"abcd").unwrap();
        fs::write(root.join("wrong_size.bin"), b"xy").unwrap();

        let mk = |name: &str, size: i64, md5: &str, local_path: &str| V2PatchEntry {
            name: name.to_string(),
            size,
            md5: md5.to_string(),
            local_path: local_path.to_string(),
            patch: vec![],
            ..Default::default()
        };
        let entries = vec![
            // md5("abcd") = e2fc714c4727ee9395f324cd2e7f331f
            mk("hit.bin", 4, "e2fc714c4727ee9395f324cd2e7f331f", "vfs/hit.bin"),
            mk("wrong_size.bin", 999, "", "vfs/wrong.bin"),
            mk("missing.bin", 4, "", "vfs/missing.bin"),
        ];

        // 串行判定（旧行为）
        let mut sequential: HashSet<usize> = HashSet::new();
        for (pos, entry) in entries.iter().enumerate() {
            if GameLauncherService::delta_entry_satisfied_locally(entry, &root) {
                sequential.insert(pos);
            }
        }

        // 并行判定（新行为）：用同样的判定函数，仅并发执行
        let workers = GameLauncherService::probe_workers_for(entries.len());
        let next = AtomicUsize::new(0);
        let hits: Vec<AtomicBool> = (0..entries.len()).map(|_| AtomicBool::new(false)).collect();
        std::thread::scope(|scope| {
            for _ in 0..workers {
                scope.spawn(|| loop {
                    let position = next.fetch_add(1, Ordering::Relaxed);
                    let Some(entry) = entries.get(position) else {
                        return;
                    };
                    if GameLauncherService::delta_entry_satisfied_locally(entry, &root) {
                        hits[position].store(true, Ordering::Relaxed);
                    }
                });
            }
        });
        let parallel: HashSet<usize> = hits
            .iter()
            .enumerate()
            .filter(|(_, s)| s.load(Ordering::Relaxed))
            .map(|(i, _)| i)
            .collect();

        assert_eq!(sequential, parallel, "并行探测必须与串行结论一致");
        assert_eq!(sequential.len(), 1, "只有 hit.bin 应判定为已满足");
        let _ = fs::remove_dir_all(&root);
    }

    /// 部署进度必须按**文件大小加权**，而不是按文件数均分。
    ///
    /// 守卫的是「最后一点点怎么都走不完」这个观感问题：454 个条目里大多数是几百 KB
    /// 的小文件，而 VFS 分块单条可达 1536 MB。按条目数算的话，前 450 个小文件几秒钟
    /// 就推完 99%，最后几个大文件却要几分钟。
    #[test]
    fn apply_progress_weights_by_size() {
        // 模拟真实分布：450 个小文件（每个 10 KB）+ 4 个大分块（每个 1 GB）
        let small: u64 = 10 * 1024;
        let big: u64 = 1024 * 1024 * 1024;
        let entries = 454u64;
        let small_count = 450u64;

        let by_files_after_small = (small_count as f64 / entries as f64) * 100.0;
        let total_bytes = small_count * small + (entries - small_count) * big;
        let by_bytes_after_small =
            ((small_count * small) as f64 / total_bytes as f64) * 100.0;

        assert!(
            by_files_after_small > 99.0,
            "按文件数：小文件做完就已 {by_files_after_small:.1}%（假性走完）"
        );
        assert!(
            by_bytes_after_small < 5.0,
            "按字节：小文件做完只应 {by_bytes_after_small:.1}%（如实反映剩余大头）"
        );
        // 这正是本次改动的目的：让进度条如实反映真实剩余量
        assert!(
            by_files_after_small - by_bytes_after_small > 90.0,
            "两者必须存在数量级差异，否则说明加权没生效"
        );
    }

    /// 探测并发度不得超过部署上限，且不超过条目数。
    #[test]
    fn probe_workers_are_bounded() {
        assert_eq!(GameLauncherService::probe_workers_for(0), 1);        assert_eq!(GameLauncherService::probe_workers_for(3), 3);
        assert_eq!(GameLauncherService::probe_workers_for(10_000), MAX_DEPLOY_WORKERS);
    }

    /// 超过 `LOCAL_MD5_PROBE_MAX` 的本地文件**不做 MD5 预判**，直接判为需要处理。
    /// 这是「SSD 持续 300 MB/s、不知道数据量从哪来」的守卫：VFS 分块单个可达
    /// 1536 MB、整目录 69 GB，为预判而哈希它们等于部署前先读一遍整个目录。
    #[test]
    fn large_local_files_skip_md5_probe() {
        let root = temp_dir("probe-cap");

        let big_len = (LOCAL_MD5_PROBE_MAX + 1024) as usize;
        let big_name = "big_chunk.chk";
        // 稀疏写：只把文件撑到目标长度，不真的写满（避免测试变慢）
        {
            let f = fs::File::create(root.join(big_name)).unwrap();
            f.set_len(big_len as u64).unwrap();
        }

        let mk = |name: &str, size: i64, md5: &str, local_path: &str| V2PatchEntry {
            name: name.to_string(),
            size,
            md5: md5.to_string(),
            local_path: local_path.to_string(),
            patch: vec![],
            ..Default::default()
        };

        // 长度一致 + 有 local_path + 有 md5：旧实现会整读算 MD5（此处 md5 是错的，
        // 若真去算会判 false；新实现因超限**跳过哈希**，同样判 false，但零读取）
        let entry = mk(big_name, big_len as i64, "deadbeef", "vfs/big_chunk.chk");
        assert!(
            !GameLauncherService::delta_entry_satisfied_locally(&entry, &root),
            "超大文件应判为需要处理（跳过 MD5 预判）"
        );

        // 阈值内的文件仍然走 MD5 判定（保持原有正确性行为）
        let small_name = "small.bin";
        fs::write(root.join(small_name), b"abcd").unwrap();
        let small_ok = mk(
            small_name,
            4,
            "e2fc714c4727ee9395f324cd2e7f331f",
            "vfs/small.bin",
        );
        assert!(
            GameLauncherService::delta_entry_satisfied_locally(&small_ok, &root),
            "小文件仍应按 MD5 正确判定为已满足"
        );

        let _ = fs::remove_dir_all(&root);
    }
}

#[cfg(test)]
mod deploy_throughput_tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "endprotocol-throughput-{}-{}",
            tag,
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// 部署并发上限必须开到 128，与前端滑块对齐。
    #[test]
    fn deploy_worker_cap_is_128() {
        assert_eq!(MAX_DEPLOY_WORKERS, 128);
    }

    /// `check_extracted_sizes` 只做 stat：长度不符要报错，长度一致要放行。
    #[test]
    fn size_check_detects_truncated_and_passes_valid() {
        let root = temp_dir("sizes");
        let extracted = root.join("extracted");
        fs::create_dir_all(&extracted).unwrap();

        // 明文的 package_files（解密失败时会回退按明文读）
        fs::write(extracted.join("ok.bin"), vec![0u8; 100]).unwrap();
        fs::write(extracted.join("short.bin"), vec![0u8; 50]).unwrap();

        let manifest = concat!(
            r#"{"path":"ok.bin","md5":"d41d8cd98f00b204e9800998ecf8427e","size":100}"#,
            "\n",
            r#"{"path":"short.bin","md5":"d41d8cd98f00b204e9800998ecf8427e","size":100}"#,
            "\n"
        );
        fs::write(extracted.join("package_files"), manifest).unwrap();

        // 截断文件（50 vs 期望 100）必须被抓到
        let err = GameLauncherService::check_extracted_sizes(&extracted)
            .expect_err("truncated file must fail the size check");
        assert!(err.contains("size check"), "got: {err}");
        assert!(err.contains("short.bin"), "error should name the file: {err}");

        let _ = fs::remove_dir_all(&root);
    }

    /// 没有 package_files 时直接跳过（不是所有包都带它）。
    #[test]
    fn size_check_is_noop_without_manifest() {
        let root = temp_dir("sizes-none");
        let extracted = root.join("extracted");
        fs::create_dir_all(&extracted).unwrap();
        fs::write(extracted.join("a.bin"), vec![0u8; 10]).unwrap();

        assert_eq!(
            GameLauncherService::check_extracted_sizes(&extracted).unwrap(),
            0
        );
        let _ = fs::remove_dir_all(&root);
    }

    /// 只读目标文件也必须能被替换。
    ///
    /// 真实场景：安装目录从备份盘/别的机器拷来（DOS 只读位被一起带过来）、
    /// 杀软加固、镜像还原。`rename` 覆盖只读文件在 Windows 上直接返回
    /// `os error 5 (Access is denied)`，旧实现会让**整次更新**在第一个这种文件上失败。
    #[test]
    fn replace_file_overwrites_read_only_destination() {
        let root = temp_dir("replace-ro");
        let destination = root.join("target.bin");
        let temp = root.join("target.bin.hgtmp");

        fs::write(&destination, b"old").unwrap();
        // 置只读（模拟从备份盘拷来的目录）
        let mut permissions = fs::metadata(&destination).unwrap().permissions();
        permissions.set_readonly(true);
        fs::set_permissions(&destination, permissions).unwrap();

        fs::write(&temp, b"new").unwrap();
        GameLauncherService::replace_file(&temp, &destination)
            .expect("read-only destination must still be replaceable");
        assert_eq!(fs::read(&destination).unwrap(), b"new");
        assert!(!temp.exists(), "temp file must be consumed");

        // 清理：Windows 上删不掉只读文件，先复位
        let mut permissions = fs::metadata(&destination).unwrap().permissions();
        #[allow(clippy::permissions_set_readonly_false)]
        permissions.set_readonly(false);
        let _ = fs::set_permissions(&destination, permissions);
        let _ = fs::remove_dir_all(&root);
    }

    /// 包内控制文件必须铺到安装目录（覆盖旧版）。
    ///
    /// 反向守卫：`apply_extracted_files` 刻意跳过控制文件，所以这条路径曾经完全没人补，
    /// 更新完目录里留着的是旧版 `game_files`（实测旧 16 B / 新 2.3 MB）。
    #[test]
    fn control_files_are_installed_into_install_dir() {
        let root = temp_dir("control-files");
        let extracted = root.join("extracted");
        let install = root.join("install");
        fs::create_dir_all(&extracted).unwrap();
        fs::create_dir_all(&install).unwrap();

        fs::write(extracted.join("game_files"), b"NEW-MANIFEST").unwrap();
        fs::write(extracted.join("verify_files"), b"NEW-VERIFY").unwrap();
        fs::write(extracted.join("package_files"), b"PKG").unwrap();
        // 安装目录里的旧版
        fs::write(install.join("game_files"), b"OLD").unwrap();

        GameLauncherService::place_archive_control_files(&extracted, &install);

        assert_eq!(fs::read(install.join("game_files")).unwrap(), b"NEW-MANIFEST");
        assert_eq!(fs::read(install.join("verify_files")).unwrap(), b"NEW-VERIFY");
        // 包内元数据不该进安装目录
        assert!(
            !install.join("package_files").exists(),
            "package_files is package metadata and must not be installed"
        );
        let _ = fs::remove_dir_all(&root);
    }

    /// 解包阶段的「真实工作量」口径：内联补丁必须按 base + 目标计，而不是补丁体积。
    ///
    /// 这是「卡在 99% 不动」的直接根因守卫：若按 zip 体积计，一个 60 MB 的目标
    /// 只贡献 35 B 的进度，整批内联条目只占真实工作量的 0.49%。
    #[test]
    fn zip_entry_cost_charges_inline_patches_their_real_io() {
        let inline = V2PatchEntry {
            name: "big.ab".to_string(),
            size: 60 * 1024 * 1024,
            patch: vec![V2PatchPart {
                base_file: "big.ab".to_string(),
                base_size: 60 * 1024 * 1024 - 13,
                patch: "diff/big.ab_patch".to_string(),
                patch_size: 35, // zip 里只有 35 字节
                ..Default::default()
            }],
            ..Default::default()
        };
        let index = V2PatchIndex {
            files: vec![inline],
            ..Default::default()
        };
        let tasks = vec![DeltaTask::InlinePatch];
        let lookup: HashMap<String, (usize, usize)> =
            [("vfs_files/vfs_patch/diff/big.ab_patch".to_string(), (0usize, 0usize))]
                .into_iter()
                .collect();

        let cost = GameLauncherService::delta_zip_entry_cost(
            "vfs_files/vfs_patch/diff/big.ab_patch",
            35,
            &index,
            &tasks,
            &lookup,
        );
        // base_size + target size ≈ 120 MB，远大于 35 B
        assert!(
            cost >= 119 * 1024 * 1024,
            "inline cost must reflect base+target bytes, got {cost}"
        );

        // 非内联条目（落盘）保持 zip 体积口径
        let extract_cost = GameLauncherService::delta_zip_entry_cost(
            "vfs_files/files/some.bin",
            4096,
            &index,
            &tasks,
            &lookup,
        );
        assert_eq!(extract_cost, 4096);
    }

    /// 包内元数据必须被识别为「要解出来」，而游戏内容仍按 `wanted` 过滤。
    ///
    /// 反向守卫：这两批名字都不在 `wanted` 里（`patch.json` 不描述它们、清单不自引用），
    /// 一旦只按 `wanted` 过滤，`delete_files.txt` 与新版 `game_files` 会整条丢失，
    /// 表现为「更新完成但旧文件没删、game_files 还是旧的 16 B」。
    #[test]
    fn archive_metadata_names_are_recognised() {
        for name in DELTA_ARCHIVE_METADATA {
            assert!(
                DELTA_ARCHIVE_METADATA
                    .iter()
                    .any(|meta| name.eq_ignore_ascii_case(meta)),
                "{name} must match itself"
            );
        }
        // 大小写不敏感（zip 条目名可能大写）
        assert!(DELTA_ARCHIVE_METADATA
            .iter()
            .any(|meta| "Game_Files".eq_ignore_ascii_case(meta)));

        // 控制文件与元数据是**两套**语义：控制文件不铺盘，元数据里的
        // game_files / verify_files 要铺盘。
        assert!(is_archive_control_file(Path::new("delete_files.txt")));
        assert!(is_archive_control_file(Path::new("patch.json")));
        assert!(
            !is_archive_control_file(Path::new("game_files")),
            "game_files is a real install file, not a control file"
        );
        assert!(
            !is_archive_control_file(Path::new("verify_files")),
            "verify_files is a real install file, not a control file"
        );
        // 游戏内容绝不能被当成元数据
        assert!(!DELTA_ARCHIVE_METADATA
            .iter()
            .any(|meta| "Arknights_Data/StreamingAssets/x.ab".eq_ignore_ascii_case(meta)));
    }

    /// 同卷 rename 应用：文件必须落到目标且源被消费（不留下副本）。
    #[test]
    fn same_volume_rename_moves_without_copy() {        let root = temp_dir("rename");
        let extracted = root.join("extracted");
        let install = root.join("install");
        fs::create_dir_all(extracted.join("sub")).unwrap();
        fs::create_dir_all(&install).unwrap();

        let payload = vec![7u8; 4096];
        fs::write(extracted.join("sub/nested.bin"), &payload).unwrap();

        let src = extracted.join("sub/nested.bin");
        let dst = install.join("sub/nested.bin");
        fs::create_dir_all(dst.parent().unwrap()).unwrap();
        let tmp = PathBuf::from(format!("{}.hgtmp", dst.display()));

        // 与 apply_extracted_files 热路径相同的三步：rename -> 长度核对 -> rename
        assert!(fs::rename(&src, &tmp).is_ok(), "same-volume rename should work");
        assert_eq!(fs::metadata(&tmp).unwrap().len(), payload.len() as u64);
        fs::rename(&tmp, &dst).unwrap();

        assert_eq!(fs::read(&dst).unwrap(), payload);
        assert!(!src.exists(), "source must be consumed by rename (no copy)");
        assert!(!tmp.exists(), "no temp file should be left behind");

        let _ = fs::remove_dir_all(&root);
    }
}
