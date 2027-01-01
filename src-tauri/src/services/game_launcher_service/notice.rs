use super::*;

impl GameLauncherService {
    /// 通用 batch_proxy 请求（web API）
    pub(super) async fn batch_proxy_web(
        &self,
        channel: &GameChannel,
        proxy_reqs: serde_json::Value,
    ) -> Result<BatchProxyResponse, String> {
        let req_body = serde_json::json!({
            "seq": channel.seq(),
            "proxy_reqs": proxy_reqs
        });

        let resp = capture::send(
            &self.http_client,
            self.http_client.post(channel.web_api_url()).json(&req_body),
        )
        .await
        .map_err(|e| format!("Web API request failed: {}", e))?;

        let text = resp
            .text()
            .await
            .map_err(|e| format!("Failed to read response body: {}", e))?;

        // Log the raw response for debugging announcement parsing
        if let Ok(raw) = serde_json::from_str::<serde_json::Value>(&text) {
            if let Some(rsps) = raw.get("proxy_rsps").and_then(|v| v.as_array()) {
                for (i, rsp) in rsps.iter().enumerate() {
                    let kind = rsp.get("kind").and_then(|v| v.as_str()).unwrap_or("?");
                    crate::safe_eprintln!("[Launcher] proxy_rsps[{}] kind={}", i, kind);
                    if let Some(ann_rsp) = rsp.get("get_announcement_rsp") {
                        crate::safe_eprintln!(
                            "[Launcher]   get_announcement_rsp keys: {:?}",
                            ann_rsp.as_object().map(|m| m.keys().collect::<Vec<_>>())
                        );
                        if let Some(tabs) = ann_rsp.get("tabs") {
                            let tab_arr = tabs.as_array();
                            crate::safe_eprintln!(
                                "[Launcher]   tabs count: {}",
                                tab_arr.map_or(0, |a| a.len())
                            );
                            if let Some(tabs) = tab_arr {
                                for (ti, tab) in tabs.iter().enumerate() {
                                    let tab_name =
                                        tab.get("tabName").and_then(|v| v.as_str()).unwrap_or("?");
                                    let ann_count = tab
                                        .get("announcements")
                                        .and_then(|v| v.as_array())
                                        .map_or(0, |a| a.len());
                                    crate::safe_eprintln!(
                                        "[Launcher]     tab[{}] name={}, announcements={}",
                                        ti,
                                        tab_name,
                                        ann_count
                                    );
                                }
                            }
                        } else {
                            crate::safe_eprintln!(
                                "[Launcher]   no 'tabs' key in get_announcement_rsp"
                            );
                        }
                    }
                    if let Some(banner_rsp) = rsp.get("get_banner_rsp") {
                        let count = banner_rsp
                            .get("banners")
                            .and_then(|v| v.as_array())
                            .map_or(0, |a| a.len());
                        crate::safe_eprintln!("[Launcher]   get_banner_rsp: {} banners", count);
                    }
                }
            }
        }

        let body: BatchProxyResponse = serde_json::from_str(&text)
            .map_err(|e| format!("Failed to parse web API response: {}", e))?;

        Ok(body)
    }

    /// 获取 Banner 列表
    pub async fn get_banners(&self, channel: &GameChannel) -> Result<Vec<BannerItem>, String> {
        let mut parts = self.fetch_notice_parts(channel, &["get_banner"]).await?;

        // 该渠道没有 Banner 时用回落渠道（官服 / 国际服）的补上。
        if parts.banners.is_empty() {
            if let Some(fallback) = channel.notice_fallback_channel() {
                if let Ok(fb) = self.fetch_notice_parts(&fallback, &["get_banner"]).await {
                    parts.banners = fb.banners;
                }
            }
        }

        Ok(parts.banners)
    }

    /// 获取公告列表
    pub async fn get_announcements(
        &self,
        channel: &GameChannel,
    ) -> Result<Vec<AnnouncementItem>, String> {
        let mut parts = self
            .fetch_notice_parts(channel, &["get_announcement"])
            .await?;

        // 该渠道没有公告时用回落渠道（官服 / 国际服）的补上。
        if parts.announcements.is_empty() {
            if let Some(fallback) = channel.notice_fallback_channel() {
                if let Ok(fb) = self
                    .fetch_notice_parts(&fallback, &["get_announcement"])
                    .await
                {
                    parts.announcements = fb.announcements;
                }
            }
        }

        Ok(parts.announcements)
    }

    /// 获取启动器公告内容（Banner + 公告合并返回）

    pub(super) async fn batch_proxy_web_raw(
        &self,
        channel: &GameChannel,
        proxy_reqs: serde_json::Value,
    ) -> Result<serde_json::Value, String> {
        let req_body = serde_json::json!({
            "seq": channel.seq(),
            "proxy_reqs": proxy_reqs
        });

        // 只有单元测试会设置 `notice_api_base`（把公告请求指向本地 mock）；
        // 生产路径始终用渠道的真实地址。
        #[cfg(test)]
        let url = match self.notice_api_base.as_deref() {
            Some(base) => format!("{}/api/proxy/web/batch_proxy", base.trim_end_matches('/')),
            None => channel.web_api_url().to_string(),
        };
        #[cfg(not(test))]
        let url = channel.web_api_url().to_string();

        let resp = capture::send(
            &self.http_client,
            self.http_client.post(url).json(&req_body),
        )
        .await
        .map_err(|e| format!("Web API request failed: {}", e))?;

        let text = resp
            .text()
            .await
            .map_err(|e| format!("Failed to read response body: {}", e))?;

        let raw: serde_json::Value = serde_json::from_str(&text)
            .map_err(|e| format!("Failed to parse web API response: {}", e))?;

        Ok(raw)
    }

    /// 获取启动器公告内容（Banner + 公告 + 右侧栏）
    ///
    /// 三项内容各自独立回落：某渠道拿不到公告就用官服（国际服渠道用 Global）的，
    /// 拿不到右侧栏同理——线上 B 服三项全空、官服三项齐全。
    pub async fn get_notice_content(
        &self,
        channel: &GameChannel,
    ) -> Result<LauncherNoticeContent, String> {
        let mut parts = self
            .fetch_notice_parts(channel, &["get_banner", "get_announcement", "get_sidebar"])
            .await?;

        // 该渠道缺哪一项，就用回落渠道补哪一项。
        let needs_fallback =
            parts.banners.is_empty() || parts.announcements.is_empty() || parts.sidebars.is_empty();

        if needs_fallback {
            if let Some(fallback) = channel.notice_fallback_channel() {
                match self
                    .fetch_notice_parts(
                        &fallback,
                        &["get_banner", "get_announcement", "get_sidebar"],
                    )
                    .await
                {
                    Ok(fb) => {
                        if parts.banners.is_empty() {
                            parts.banners = fb.banners;
                        }
                        if parts.announcements.is_empty() {
                            parts.announcements = fb.announcements;
                        }
                        if parts.sidebars.is_empty() {
                            parts.sidebars = fb.sidebars;
                        }
                    }
                    Err(e) => {
                        crate::safe_eprintln!(
                            "[Launcher] notice fallback to {:?} failed: {}",
                            fallback,
                            e
                        );
                    }
                }
            }
        }

        crate::safe_eprintln!(
            "[Launcher] get_notice_content result: {} banners, {} announcements, {} sidebars",
            parts.banners.len(),
            parts.announcements.len(),
            parts.sidebars.len()
        );

        Ok(LauncherNoticeContent {
            banners: parts.banners,
            announcements: parts.announcements,
            sidebars: parts.sidebars,
        })
    }

    /// 一次 `web/batch_proxy` 请求拉取指定的公告类内容。
    ///
    /// `kinds` 取接口的完整 kind 名（`get_banner` / `get_announcement` / `get_sidebar`），
    /// 请求体里的键是 `<kind>_req`（如 `get_banner_req`）。
    ///
    /// 参数直接用渠道自己的 appcode/channel/sub_channel，**不做**任何预先替换：
    /// 回落由调用方在拿到空结果后决定，避免"B 服"这种硬替换把官服内容原样顶掉
    /// （官方 B 服本来就与官服同内容，行为一致；但明日方舟 B 服 appcode 相同、
    /// channel 不同，硬替换会丢掉该渠道真正独有的数据）。
    pub(super) async fn fetch_notice_parts(
        &self,
        channel: &GameChannel,
        kinds: &[&str],
    ) -> Result<NoticeParts, String> {
        let proxy_reqs: Vec<serde_json::Value> = kinds
            .iter()
            .map(|kind| {
                let req_key = format!("{}_req", kind);
                serde_json::json!({
                    "kind": kind,
                    req_key: {
                        "appcode": channel.app_code(),
                        "language": "zh-cn",
                        "channel": channel.channel(),
                        "sub_channel": channel.sub_channel(),
                        "platform": "Windows",
                        "source": "launcher"
                    }
                })
            })
            .collect();

        let raw = self
            .batch_proxy_web_raw(channel, serde_json::Value::Array(proxy_reqs))
            .await?;
        Ok(Self::parse_notice_parts(&raw))
    }

    /// 从 `batch_proxy` 的原始响应里解析出 Banner / 公告 / 右侧栏三项。
    pub(super) fn parse_notice_parts(raw: &serde_json::Value) -> NoticeParts {
        let mut parts = NoticeParts::default();

        let Some(rsps) = raw.get("proxy_rsps").and_then(|v| v.as_array()) else {
            return parts;
        };

        for rsp in rsps {
            let kind = rsp.get("kind").and_then(|v| v.as_str()).unwrap_or("");

            if kind == "get_banner" {
                if let Some(banner_rsp) = rsp.get("get_banner_rsp") {
                    if let Some(items) = banner_rsp.get("banners").and_then(|v| v.as_array()) {
                        for b in items {
                            let image_url = b
                                .get("url")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string();
                            let jump_url = b
                                .get("jump_url")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string();
                            if !image_url.is_empty() {
                                parts.banners.push(BannerItem {
                                    image_url,
                                    jump_url,
                                });
                            }
                        }
                    }
                }
            }

            if kind == "get_announcement" {
                if let Some(ann_rsp) = rsp.get("get_announcement_rsp") {
                    if let Some(tabs) = ann_rsp.get("tabs").and_then(|v| v.as_array()) {
                        for tab in tabs {
                            let tab_name = tab
                                .get("tabName")
                                .or_else(|| tab.get("tab_name"))
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string();
                            if let Some(items) = tab.get("announcements").and_then(|v| v.as_array())
                            {
                                for a in items {
                                    let title = a
                                        .get("title")
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("")
                                        .trim()
                                        .to_string();
                                    let content = a
                                        .get("content")
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("")
                                        .trim()
                                        .to_string();
                                    let display_title =
                                        if !title.is_empty() { title } else { content };
                                    if display_title.is_empty() {
                                        continue;
                                    }

                                    let date = a
                                        .get("start_ts")
                                        .or_else(|| a.get("startTs"))
                                        .and_then(|v| {
                                            if let Some(s) = v.as_str() {
                                                s.parse::<i64>().ok()
                                            } else {
                                                v.as_i64()
                                            }
                                        })
                                        .map(|ts| {
                                            let secs = if ts > 1_000_000_000_000 {
                                                ts / 1000
                                            } else {
                                                ts
                                            };
                                            let dt = chrono::DateTime::from_timestamp(secs, 0)
                                                .unwrap_or_default();
                                            dt.format("%m/%d").to_string()
                                        })
                                        .unwrap_or_default();

                                    let jump_url = a
                                        .get("jump_url")
                                        .or_else(|| a.get("jumpUrl"))
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("")
                                        .to_string();

                                    parts.announcements.push(AnnouncementItem {
                                        category: tab_name.clone(),
                                        title: display_title,
                                        date,
                                        jump_url,
                                    });
                                }
                            }
                        }
                    }
                }
            }
        }

        parts.sidebars = Self::parse_sidebars(raw);
        parts
    }

    /// 解析 `get_sidebar_rsp`：把「条目自身」与「sidebar_labels[0]」两处链接合并成扁平列表。
    ///
    /// 官方数据不一致：社媒条目把地址放在 `pic.url`（二维码）+ `jump_url`，
    /// 而 `CS` 这类条目 `pic` 为 null、地址只在 `sidebar_labels[0].jump_url`。
    /// 侧边栏解析失败不影响公告主流程，故整体失败时返回空列表。
    pub(super) fn parse_sidebars(raw: &serde_json::Value) -> Vec<SidebarItem> {
        let mut sidebars = Vec::new();

        let Some(rsps) = raw.get("proxy_rsps").and_then(|v| v.as_array()) else {
            return sidebars;
        };

        for rsp in rsps {
            let Some(sidebar_rsp) = rsp.get("get_sidebar_rsp") else {
                continue;
            };

            let parsed: SidebarRsp = match serde_json::from_value(sidebar_rsp.clone()) {
                Ok(v) => v,
                Err(e) => {
                    crate::safe_eprintln!("[Launcher] Failed to parse get_sidebar_rsp: {}", e);
                    return sidebars;
                }
            };

            for item in parsed.sidebars {
                let label = item.sidebar_labels.first();

                // 链接、二维码与文案都优先取条目自身，缺失时回退到第一条 label（CS 即属此类）
                let jump_url = if !item.jump_url.is_empty() {
                    item.jump_url.clone()
                } else {
                    label.map(|l| l.jump_url.clone()).unwrap_or_default()
                };
                let qr_url = match &item.pic {
                    Some(pic) if !pic.url.is_empty() => pic.url.clone(),
                    _ => label.map(|l| l.pic_url.clone()).unwrap_or_default(),
                };
                let title = match &item.pic {
                    Some(pic) if !pic.description.as_deref().unwrap_or("").is_empty() => {
                        pic.description.clone().unwrap_or_default()
                    }
                    _ => label.map(|l| l.content.clone()).unwrap_or_default(),
                };
                let need_token = item.need_token || label.map(|l| l.need_token).unwrap_or(false);

                sidebars.push(SidebarItem {
                    media: item.media,
                    display_type: item.display_type,
                    title,
                    qr_url,
                    jump_url,
                    need_token,
                });
            }
        }

        sidebars
    }

    /// 获取启动器背景媒体（图片或视频）
    pub async fn get_background_image(
        &self,
        channel: &GameChannel,
    ) -> Result<Option<BackgroundMedia>, String> {
        let proxy_reqs = serde_json::json!([{
            "kind": "get_main_bg_image",
            "get_main_bg_image_req": {
                "appcode": channel.app_code(),
                "language": "zh-cn",
                "channel": channel.channel(),
                "sub_channel": channel.sub_channel(),
                "platform": "Windows",
                "source": "launcher"
            }
        }]);

        let body = self.batch_proxy_web(channel, proxy_reqs).await?;

        crate::safe_eprintln!(
            "[Launcher] Background API proxy_rsps count: {}",
            body.proxy_rsps.len()
        );

        for (i, rsp) in body.proxy_rsps.iter().enumerate() {
            crate::safe_eprintln!("[Launcher] proxy_rsp[{}] kind={:?}", i, rsp.kind);
            if let Some(ref bg_rsp) = rsp.get_main_bg_image_rsp {
                crate::safe_eprintln!("[Launcher] get_main_bg_image_rsp: {:?}", bg_rsp);
                if let Some(ref bg_data) = bg_rsp.main_bg_image {
                    let url = bg_data.url.clone();
                    let alt = bg_data.video_url.clone().filter(|u| !u.is_empty());
                    let url_is_video = self.classify_media_type(&url) == "video";

                    // 接口把图片和视频放在同一条响应里，两者都返回给前端，
                    // 由前端根据用户设置选择展示图片还是视频
                    let (image_url, video_url) = if url_is_video {
                        // url 本身就是视频，另一个字段若是图片则作为图片
                        let image = alt
                            .clone()
                            .filter(|u| self.classify_media_type(u) != "video");
                        (image, Some(url))
                    } else {
                        let video = alt.filter(|u| self.classify_media_type(u) == "video");
                        (if url.is_empty() { None } else { Some(url) }, video)
                    };

                    crate::safe_eprintln!(
                        "[Launcher] Background media found: image={:?}, video={:?}",
                        image_url,
                        video_url
                    );
                    return Ok(Some(BackgroundMedia {
                        image_url,
                        video_url,
                    }));
                }
            }
        }

        crate::safe_eprintln!("[Launcher] No background media found in response");
        Ok(None)
    }

    /// 判断 URL 的媒体类型
    pub(super) fn classify_media_type(&self, url: &str) -> String {
        let lower = url.to_lowercase();
        if lower.ends_with(".mp4")
            || lower.ends_with(".webm")
            || lower.ends_with(".ogg")
            || lower.contains(".mp4?")
            || lower.contains(".webm?")
        {
            "video".to_string()
        } else {
            "image".to_string()
        }
    }
}
