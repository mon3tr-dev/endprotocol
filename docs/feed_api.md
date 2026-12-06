# 森空岛首页媒体推送（推荐流）逆向说明

> 本文由 `F:\catch` 的 Android 客户端抓包（`Skland/2.6.0`，`vcode=200600038`）
> 与同批次的 data-lake 埋点数据交叉验证得出，用于指导 EndProtocol 中
> 「森空岛媒体推送」功能的实现。**所有结论都标注了证据来源**（抓包序号
> `seq` = 文件名前缀 `[N]`）。
>
> 抓包时间：2026-12-05 16:48:31 ~ 16:49:58（UTC+8）。

---

## 1. 一条推荐流的完整生命周期

App 冷启动到「推荐流里的某条内容被点赞/收藏/评论」的全部请求，按时间顺序：

| # | seq | 请求 | 作用 |
|---|-----|------|------|
| 1 | 195 | `GET /api/v1/im/login-sign` | IM 登录票据（长连接用，与内容无关） |
| 2 | 203 | `GET /api/v1/rn/version/check` | RN 热更检查 |
| 3 | 205 | `GET /api/v1/sticker-category/list` | 表情包（评论用） |
| 4 | 208/240 | `GET /api/v1/conf/resource` | 皮肤/资源包版本（签到动画等） |
| 5 | 212 | `GET /api/v1/abtest/hit?caller=client` | **实验开关**，决定信息流形态 |
| 6 | 215/232 | `GET /api/v1/user/config` | 隐私/订阅/个性化推荐开关 |
| 7 | 216 | `GET /api/v1/user` | 当前登录用户 + 社区互动计数 |
| 8 | 219 | `GET /api/v1/game` | 游戏列表 + **首页 Tab**（关注/推荐/版区） |
| 9 | 229 | `GET /api/v1/unread/count` | 未读数（点赞/收藏/评论被回复） |
| 10 | 233/261 | `GET /api/v1/bulletins/list?gameId=999&cateId=0` | 顶部公告条 |
| 11 | **234 / 262** | **`GET /api/v2/rec/index`** | **推荐流主体（首页信息流）** |
| 12 | 237 | `GET /api/v1/preload/resource/list` | 开屏图 / 开屏广告 |
| 13 | 241 | `GET /api/v1/action/attitude/conf` | 点赞态度（6 种表情）配置 |
| 14 | 271 | `GET /api/v2/item?id=…` | 内容详情（点击卡片后） |
| 15 | 273/285/286/288 | `GET /api/v2/comment/list-by-item` | 评论列表（hot 排序，pageToken 2/3/4 翻页） |
| 16 | 292 | `POST /api/v1/action/item/like` | **点赞** |
| 17 | 294 | `POST /api/v1/action/trigger` | **收藏**（`action=21`） |
| 18 | 318 | `POST /api/v2/comment/submit` | **发表评论** |
| 19 | 317 | `GET /api/v1/link/solve` | 正文里的 skland:// 链接解析 |

> ⚠️ 抓包里**没有**任何「取消点赞 / 取消收藏 / 删除评论」的请求
> （用户只做了正向操作）。
>
> **实现说明（已落地）**：`action/item/like`（seq 292）与 `action/trigger`
> （seq 294，`action=21`）都是**切换式**接口 —— 同一个 body 再发一次即取消，
> 所以取消点赞/收藏**不需要新端点**，复用同一请求即可。`comment/submit`
> （seq 318）已按抓包结构实现（见 §4）。删除评论、回复评论仍未验证（§9）。

---

## 2. 推荐流接口 `GET /api/v2/rec/index`

### 2.1 请求

```
GET https://zonai.skland.com/api/v2/rec/index
    ?gameId=0&cateId=0&sortType=1&pageToken=&pageSize=10&list_id=<uuid>
```

| 参数 | 抓包实测值 | 说明 |
|------|-----------|------|
| `gameId` | `0` | 0 = 全部游戏（首页「推荐」Tab）。其它值见 §5 |
| `cateId` | `0` | 0 = 全部分区 |
| `sortType` | `1` | 1 = 推荐排序（另有 `2` 热榜 — **未验证**） |
| `pageToken` | `""`（首页）/ `"2"` / `"3"` … | **首屏必须传空串，不能省略** |
| `pageSize` | `10` | 客户端固定 10 |
| `list_id` | `1c639140-…` / `ed48f058-…` | **每次下拉刷新新生成一个 UUID v4**；翻页沿用同一个 |

签名相关（由 `call_skland_api` 统一注入，见 §7）：

- `sign` 的输入是 **query string 原文**（`sign_input = query`），必须与拼进
  URL 的那一份**逐字节一致**，参数顺序不能变。
- 抓包里 `rid` 头固定为 `13065ffa4f2532a047f`（整个 App 生命周期不变）。
- `timestamp` 为秒级 Unix 时间戳。

### 2.2 响应结构

```jsonc
{
  "code": 0,
  "message": "OK",
  "timestamp": "1796489319",
  "data": {
    "list": [ /* 见 2.3 */ ],
    "pageToken": "2",        // 下一页游标；再次请求时原样回传
    "pageSize": 10,
    "hasMore": true,         // false 表示到底
    "track": {               // ★ 埋点用，必须原样带回给客户端
      "requestId": "10.6a2196f267821b411fd96b7ca424a644"
    }
  }
}
```

### 2.3 `data.list[]` —— 每一项

```jsonc
{
  "item": { … },            // 内容主体（35 个字段）
  "user": { … },            // 作者（20 个字段）
  "tags": [ … ],            // 关联话题/活动（0~5 个）
  "itemRel": { "like": false, "collect": false },   // ★ 我是否点过赞/收藏
  "userRel": { "follow": false, "fans": false, "black": false,
               "blacked": false, "blocked": false, "fansAtTs": 0 },
  "itemRts": { … },         // ★ 互动计数（见 2.5）
  "itemConfig": { "itemVisibility": 2, "commentSubmission": 2 },
  "recommendationLabels": [],
  "nameCardsInfo": { "cards": [] }
}
```

> **重要**：`list` 长度可能 > `pageSize`。抓包里 `pageSize=10` 但两次都返回
> **12 项**（服务端塞了 2 条推广/运营内容）。分页游标不要用 `len(list)` 推断。

### 2.4 `item` 关键字段

| 字段 | 示例 | 说明 |
|------|------|------|
| `id` | `"6539889"` | 内容 ID（字符串形式的数字） |
| `userId` | `"375344"` | 作者 ID |
| `gameId` | `1` | **数字**，1=明日方舟 3=终末地 100/101=社区（见 §5） |
| `cateId` | `32` | 分区 ID。32=COSPLAY，2=同人图，11/12=终末地版区… |
| `viewKind` | `1`/`2`/`3` | 1=视频 2=图文 3=纯文字（**决定卡片怎么渲染**） |
| `title` | `"包臀裙好显小肚子"` | 标题（纯文字帖可能为空） |
| `cover` | `{…}` | 封面图（见下） |
| `imageList` | `[…]` | 图集（最多看到 9 张） |
| `videoList` | `[…]` | 视频（`viewKind=1` 时有值） |
| `document` | `{…}` | 正文富文本（**列表页通常为空**，详情页才有） |
| `caption` | `[]` | 图注/字幕 |
| `tagIds` | `[474]` | 话题 ID |
| `status` / `operationStatus` / `auditStatus` | `1`/`70`/`2` | 审核状态；`operationStatus=70` 表示推荐加权 |
| `createdAtTs` / `publishedAtTs` | `"1796378027"` | **字符串**形式的秒级时间戳 |
| `latestReplyAtTs` | `"1796482094"` | 最后回复时间 |
| `moderatorRecommend` | `1` | 版主推荐 |
| `thumbnail` | `"https://…"` | 缩略图 |
| `isAIGCStatementOn` | `false` | AI 生成声明 |
| `prePublishOn` | `false` | 预发布 |

#### 图片对象（`cover` / `imageList[]`）

```jsonc
{
  "id": "6b1279957d601508626f3e7d",
  "url": "https://bbs.hycdn.cn/image/common/20261204/375344/6b12…_8c0325ea.webp",
  "width": "4000", "height": "6000", "size": "637232",
  "format": "webp", "kind": "static", "description": "",
  "infos": [                                  // ★ 预置的 CDN 缩放档位
    { "url": "…webp",                                  "style": "origin",             "width": "4000", "height": "6000" },
    { "url": "…webp?x-oss-process=style/halfScreen",   "style": "halfScreen",         "width": "580",  "height": "871"  },
    { "url": "…webp?x-oss-process=style/fullScreen",   "style": "fullScreen",         "width": "1404", "height": "2106" },
    { "url": "…webp?x-oss-process=style/thirdScreen",  "style": "thirdScreen",        "width": "386",  "height": "580"  },
    { "url": "…webp?x-oss-process=style/fullScreenLandscape", "style": "fullScreenLandscape", "width": "459", "height": "689" }
  ],
  "isAIGC": false
}
```

> **实践建议**：列表缩略图直接用 `infos` 里 `style == "thirdScreen"`（386×580）
> 或 `halfScreen` 的 URL，避免拉 4000×6000 的原图。
> `width`/`height`/`size` 都是**字符串**，反序列化时要注意。

#### 视频对象（`videoList[]`）

```jsonc
{
  "id": "6b10f6e9d95a5761072d6ba5",
  "cover": { …同图片对象… },
  "status": "transcoded",
  "infos": [
    { "url": "https://skland-vod.hycdn.cn/…-hd.m3u8?auth_key=…", "resolution": "1080P", "duration": "39513", … },
    { "url": "…-sd.m3u8?auth_key=…", "resolution": "720P", … },
    { "url": "…-ld.m3u8?auth_key=…", "resolution": "480P", … }
  ]
}
```

- 播放地址是 **HLS（m3u8）**，且带 `auth_key=<expire>-<signature>`，**会过期**。
- `duration` 是**毫秒**字符串。
- 桌面端（Tauri/WebView2）不原生支持 HLS，已接 hls.js + 媒体代理协议播放；
  见 [`components/ui/hls-video.tsx`](reference/frontend/ui_components.md) 与
  [`utils/media_proxy.rs`](reference/backend/utils.md)（代理 URL 形态与平台强相关）。

### 2.5 `itemRts` —— 互动计数（点赞/收藏/评论）

```jsonc
{
  "liked": "19248",      // ★ 点赞数（字符串）
  "collected": "665",    // ★ 收藏数
  "reposted": "0",       // 转发数
  "commented": "131",    // ★ 评论数
  "attitudes": [         // ★ 6 种「态度」点赞的细分
    { "id": "default", "count": "19232", "weight": 6 },
    { "id": "kiss",    "count": "12",    "weight": 5 },
    { "id": "call",    "count": "2",     "weight": 4 },
    { "id": "agree",   "count": "1",     "weight": 3 },
    { "id": "cry",     "count": "1",     "weight": 2 },
    { "id": "shock",   "count": "0",     "weight": 1 }
  ]
}
```

`attitudes` 的 `id` 与 `/api/v1/action/attitude/conf`（seq 241）一一对应：

| id | name | 静态图 | Lottie | weight |
|----|------|--------|--------|--------|
| `default` | 点赞 | `impression_static_like.png` | `impression_lottie_like.json` | 6 |
| `kiss` | 爱你 | `impression_static_kiss.png` | … | 5 |
| `call` | 加油 | `impression_static_call.png` | … | 4 |
| `agree` | +1 | `impression_static_+1.png` | … | 3 |
| `cry` | 呜呜呜 | `impression_static_cry.png` | … | 2 |
| `shock` | 惊 | `impression_static_shock.png` | … | 1 |

资源包：`https://bbs.hycdn.cn/asset/action/attitude/impression.zip`（version `1`）。

> **注意 `liked` ≠ `sum(attitudes.count)`**：`19248` vs `19243`。两者独立统计，
> 展示时以 `liked` 为准。

### 2.6 `itemRel` —— 我自己的操作状态

```jsonc
{ "like": false, "collect": false }
```

这是**服务端返回的、当前账号对该内容的操作状态**，用来初始化按钮的高亮。
点赞/收藏成功后，客户端本地翻转这两个布尔值即可，**无需重新拉列表**
（抓包里点赞后也没有重新请求 `rec/index`）。

---

## 3. 内容详情 `GET /api/v2/item?id=<itemId>&teenager=0`

返回 `data` 的键与列表项**几乎一致**，额外多出：

| 字段 | 说明 |
|------|------|
| `data.item.document` | **正文富文本**（列表页为空，详情页才有） |
| `data.hotComment` | 热门评论（`comment` + `user` + `commentRts` + `subComments`） |

富文本 `document` 是类 Notion 的块结构：

```jsonc
{
  "id": "bce020210ce4fed6",
  "blockIds": ["u_lZdCsZ5JmWrZ1AUABU05"],
  "blockMap": {
    "u_lZdCsZ5JmWrZ1AUABU05": {
      "id": "…", "parentId": "…", "align": "left", "kind": "text",
      "text": {
        "kind": "body",
        "inlineElements": [
          { "bold": false, "italic": false, "strikeThrough": false,
            "underline": false, "color": "", "kind": "text",
            "text": { "text": "这下看懂了" } }
        ]
      }
    }
  },
  "authorMap": {}, "version": ""
}
```

> 只实现了「段落 + 纯文本」的读取。**图片块、@提及、表情、链接块均未验证**
> （抓包里的详情正文是空的 `blockMap: {}`，评论里的 document 只有 text 块）。

---

## 4. 评论 `GET /api/v2/comment/list-by-item`

```
GET /api/v2/comment/list-by-item
    ?itemId=6540057&sortType=hot&pageToken=&pageSize=10&listId=<uuid>
```

| 参数 | 实测 | 说明 |
|------|------|------|
| `itemId` | `6540057` | 内容 ID |
| `sortType` | `hot` | 热度排序（另有 `time`？**未验证**） |
| `pageToken` | `""` → `"2"` → `"3"` → `"4"` | 与 `rec/index` 一样，首屏空串 |
| `listId` | `d39b5fad-…` | 每次进入详情页新生成 UUID，4 页共用 |

响应：

```jsonc
{
  "code": 0, "message": "OK", "timestamp": "…",
  "data": {
    "list": [{
      "comment": { "id": "22789968", "userId": "5208767", "level": 1,
                   "itemId": "6540057", "itemUserId": "2209848",
                   "parentId": "6540057", "parentUserId": "2209848",
                   "replyToSubCommentId": "0", "replyToSubCommentUserId": "0",
                   "document": { …富文本… }, "caption": [], "images": [],
                   "status": 1, "createdAtTs": "1796394582",
                   "firstIpLocation": "中国", "firstLocale": "" },
      "user": { …作者… },
      "commentRts": { "liked": "41", "commented": "0" },
      "commentRelation": { "like": false, "collect": false },
      "userRelation": { … },
      "relatedItemState": { "first": false, "pinned": false },
      "relatedItemUserState": { "like": false },
      "subComments": []          // 楼中楼（抓包里全为空）
    }],
    "pageToken": "2", "pageSize": 10, "hasMore": true, "total": 46
  }
}
```

- `total` 只在评论列表里出现，用它显示「共 N 条评论」。
- `subComments` 在抓包中 4 页全为空 → **楼中楼未验证**。

### 发表评论 `POST /api/v2/comment/submit`

```jsonc
{
  "replyToObjectKind": "item",          // "item" 直接评论内容；回复评论时是别的值（未验证）
  "replyToObjectId": "6540057",
  "document": {                          // 与 item.document 同构
    "id": "3PJJA9tUY49ZGw0PnOhiuO",
    "blockIds": ["u_lZdCsZ5JmWrZ1AUABU05"],
    "blockMap": { "u_lZdCsZ5JmWrZ1AUABU05": {
      "id": "…", "parentId": "3PJJA9tUY49ZGw0PnOhiuO", "align": "left", "kind": "text",
      "text": { "kind": "body", "inlineElements": [
        { "bold": false, "italic": false, "strikeThrough": false, "underline": false,
          "color": "", "kind": "text", "text": { "text": "这下看懂了" } } ] } } },
    "authorMap": {}, "version": ""
  },
  "images": []
}
```

响应 `data.comment` + `data.user`，与列表项同构。

---

## 5. `gameId` 映射（来自 `GET /api/v1/game` seq 219）

| gameId | 名称 | appCode |
|--------|------|---------|
| 1 | 明日方舟 | arknights |
| 2 | 来自星尘 | exastris |
| 3 | 明日方舟：终末地 | endfield |
| 4 | 泡姆泡姆 | popucom |
| 100 | 纳斯特港 | — |
| 101 | 开拓芯 | — |
| 0 | **全部**（首页推荐流用这个） | — |

首页 Tab（`data.homeTabs`）：`关注 / FOLLOW`、`推荐 / RECOMMEND`、`版区 / GAME`。
抓包点开的是**推荐**。`关注` / `版区` 的接口**未在抓包中出现**。

---

## 6. 埋点（data-lake）—— 推荐算法如何被反馈

`POST https://event-log-api-data-lake-prod-cn.hypergryph.com/batch_event`，
请求体 gzip 压缩。**这是我们理解推荐机制的关键证据**。

### 6.1 与信息流相关的事件

| `#name` | 触发时机 | 关键字段 |
|---------|---------|---------|
| `view` | 进入页面 | `page=rcmd` / `post_detail` / `open_screen` |
| `refresh` | 刷新列表 | `type=auto`（冷启动）/ `type=pull`（下拉） |
| `impression` | **卡片曝光** | `post_id`、`index`（列表位置）、`context_uid`、`item_request_id` |
| `click` | 点击卡片 | 同上 |
| `feed_duration` | 离开推荐流 | `duration=12492`（毫秒） |
| `thumb_up_post` | 点赞 | `post_id`、`thumb_up_cnt` |
| `bookmark_post` | 收藏 | 同上 |
| `comment` | 发评论 | `comment_id`、`post_id` |
| `tech_comment_publication` | 评论发布成功 | — |

### 6.2 曝光事件示例

```jsonc
{
  "#name": "impression",
  "page": "rcmd", "is_masonry": 1, "display_channel_id": "0",
  "game_id": "1", "cate_id": "32", "post_type": 2,
  "target": "post", "post_id": "6539889", "index": 0,
  "hash_tags": ["1646", "415", "1645"],
  "thumb_up_cnt": 19248, "comment_cnt": 131, "pv_cnt": 0,
  "item_request_id": "10.6a2196f267821b411fd96b7ca424a644",  // ★ 见下
  "context_uid": "375344"
}
```

### 6.3 ★ `item_request_id` 就是 `rec/index` 的 `track.requestId`

已逐字节验证：

| 抓包 | `data.track.requestId` | 埋点 `item_request_id` |
|------|------------------------|------------------------|
| seq 234 | `10.6a2196f267821b411fd96b7ca424a644` | `10.6a2196f267821b411fd96b7ca424a644` |
| seq 262 | `10.2c3bef71c20e936c1d8174753444b83f` | `10.2c3bef71c20e936c1d8174753444b83f` |

**这解释了整个推荐闭环**：

1. 客户端用 `list_id`（随机 UUID）拉一页 → 服务端返回 `track.requestId`
2. 每条内容曝光时上报 `impression`，带上这份 `requestId` + 列表位置 `index`
3. 用户点击 → `click`，同一份 `requestId`
4. 进入详情 → `view(page=post_detail)`，仍是同一份 `requestId`
5. 点赞/收藏/评论 → 各自事件，仍带 `post_id` + `requestId`

也就是说 **`list_id` + `track.requestId` 是一次「推荐会话」的标识**，
服务端靠它把「这次给你排的顺序」和「你实际看了/点了/赞了哪些」关联起来做
CTR/CVR 训练。`list_id` 每次下拉刷新重生成，因此一次会话 = 一次刷新。

> EndProtocol 若要做**不污染推荐**的只读浏览，应保留 `track.requestId`
> 字段（存在数据模型里）但不发埋点 —— 代价是这些浏览不会进入用户的兴趣画像。

### 6.4 其它相关事件

- `#user_login`、`#app_start`、`view(page=open_screen)`：启动链路。
- 详情页的 `impression(target=comment, comment_id=…)`：**每条评论单独曝光**，
  `index` 从 0 累加到 29（4 页共 30 条），说明 `index` 是**跨页累加**的全局序号。
- `tech_*` 前缀是内部技术埋点（`tech_teen_popup_mark`、`tech_comment_publication`）。

---

## 7. 签名与鉴权（与现有 `call_skland_api` 的关系）

抓包里的 header（seq 234）：

```http
GET /api/v2/rec/index?... h2
host: zonai.skland.com
cred: Dw3mSNBu8KRJlV2V1rIJQUkfW2IVQ2n1
platform: 1
did: d67f3ee3ee395196
language: zh-cn
os: 35
nid: 1
vname: 2.6.0
vcode: 200600038
user-agent: Skland/2.6.0 (com.hypergryph.skland; build:200600038; Android 35; ) Okhttp/4.11.0
channel: OF
manufacturer: OPPO
rid: 13065ffa4f2532a047f
timestamp: 1796489312
sign: b24d31c0bfeaba2f79f0f8f308bd07d6        ← 32 位小写 hex
xsm: BQKlRGAaS5bEMQuWjWMOYaPxGefcZMDg0wVqvw7wVQH+A9…==
wtoken: 0004_A2471B939742B9…                ← 很长的会话令牌
is_new_tiger: 1
```

EndProtocol 现有的 `SklandService::call_skland_api` 已经能覆盖
`cred` / `dId` / `sign` / `timestamp` / `platform` / `vName` 全套，
**同样的签名算法对 `/api/v2/rec/index` 有效**（`sign` 输入 = query string 原文）。
`xsm` / `wtoken` / `nid` / `vcode` / `rid` 当前实现里**没有发送**，
但既有的 `/web/v1/user`、`/api/v1/game/*` 都能正常工作，说明这些 header
对读接口非必需（至少服务端不强制）。

---

## 8. 反爬与风控观察

- `fp-it.fengkongcloud.com`（数美设备指纹）在启动时被请求 2 次，`cloudauth-device.aliyuncs.com` 10 次 —— 与现有 `fetch_new_did` 链路一致。
- `onepass.geetest.com`（极验）2 次 —— **验证码**，只在登录/风控触发时出现。
- 图片 CDN `bbs.hycdn.cn` **不校验 Referer**（抓包里图片请求只有 `host` / `accept-encoding` / `user-agent: okhttp/4.12.0`，没有任何认证头，也没有 `Referer`）。响应 `h2 200` + `content-type: image/webp`。
- 视频 CDN `skland-vod.hycdn.cn` 的 m3u8 带 `auth_key` 过期签名。

---

## 9. 未验证 / 缺失的部分（需要补充抓包）

| # | 缺什么 | 影响 | 需要抓什么 |
|---|--------|------|-----------|
| 1 | ~~取消点赞~~ | ✅ **已按 toggle 实现**（同一端点再调一次） | 待实测确认：点两次后服务端计数是否回到原值 |
| 2 | ~~取消收藏~~ | ✅ **已按 toggle 实现**（同上） | 待实测确认 |
| 3 | `action/trigger` 的 **action 码表** | 目前只验证了 `21 = 收藏` | 关注用户 / 转发 / 屏蔽 各做一次 |
| 4 | **关注 / 取关** | `userRel.follow` 读到了但没法写 | 点「关注」按钮 |
| 5 | **评论点赞** | `commentRts.liked` 读到了但没法写 | 给别人的评论点赞 |
| 6 | **回复评论（楼中楼）** | `subComments` 全空；当前只能发**顶层**评论（`replyToObjectKind: "item"`） | 点「回复」发一条，抓 `comment/submit` 的 `replyToObjectKind`/`replyToObjectId` |
| 7 | **删除自己的评论** | — | 删除刚发的评论 |
| 8 | **关注流 / 版区流** | 首页另外两个 Tab | 切到「关注」「版区」各刷一次 |
| 9 | **`sortType=2`（热榜）** | 未验证 | 版区内切换排序 |
| 10 | **图片/视频块富文本** | 正文渲染不全 | 打开一条**带图正文**的帖子详情 |
| 11 | ~~视频播放（HLS）~~ | ✅ **已接入 hls.js**（`components/ui/hls-video.tsx`） | 可选：确认 `auth_key` 过期后的表现 |
| 12 | **楼中楼翻页** | — | 展开 `subComments` |
| 13 | **`list_id` 复用规则** | 是否必须每次新 UUID | 对照多次刷新的抓包 |
| 14 | **未登录（无 cred）能否读推荐流** | 决定是否必须绑账号 | 退出登录后刷一次首页 |
| 15 | **`xsm` / `wtoken` 是否必需** | 当前实现没发也能用，但可能有风控降级 | 对照服务端返回 `code != 0` 的场景 |

---

## 10. 抓包文件索引（`F:\catch`）

| seq | 文件 | 内容 |
|-----|------|------|
| 212 | `request/response_zonai.skland.com` | `abtest/hit`：`double_col`、`VideoFeedEnable`、`reco_auto_refresh` 等开关 |
| 219 | 同上 | `game`：6 个游戏 + `homeTabs` |
| 234 | 同上 | **rec/index 第 1 次**（12 项，trackId `…6a2196f2…`） |
| 241 | 同上 | `action/attitude/conf`：6 种点赞态度 |
| 262 | 同上 | **rec/index 第 2 次**（12 项，trackId `…2c3bef71…`） |
| 271 | 同上 | `item`：详情 + `hotComment` |
| 273/285/286/288 | 同上 | `comment/list-by-item` 第 1~4 页 |
| 292 | 同上 | **`action/item/like`**：`{"itemId":"6540057"}` |
| 294 | 同上 | **`action/trigger`**：`{"action":21,"objectId":"6540057"}` |
| 318 | 同上 | **`comment/submit`**：完整富文本 body |
| 185/257/270/290/293/295/316/319 | `*event-log-api-data-lake*` | 埋点批次（gzip） |
| 243~315 | `*bbs.hycdn.cn*` | 图片/CDN（90 个） |

主要应用开关（seq 212 `abTestJson`）：

```jsonc
{
  "VideoFeedEnable": { "type": "bool", "value": true },
  "double_col":      { "type": "bool", "value": true },   // 双列瀑布流
  "reco_auto_refresh": { "type": "bool", "value": true }, // 进入自动刷新
  "hide_reco_banner_after_refresh": { "type": "bool", "value": false },
  "feed_list_scrolling_sampling_rate": { "type": "int", "value": 10 },
  "player_type_experiment": { "type": "int", "value": 2 }
}
```
