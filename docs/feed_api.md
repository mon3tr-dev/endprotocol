# 森空岛首页媒体推送（推荐流）逆向说明

> 全文分两部分：
>
> - **第一批抓包**（`F:\catch`，`Skland/2.6.0`，2026-12-05）：推荐流、详情、评论、
>   点赞/收藏/评论的**基础闭环**，见 §1～§10。
> - **第二批抓包**（`F:\catch1`，2026-12-08）：**作者主页、关注/取关、取消点赞/
>   取消收藏的独立端点、搜索（热词/联想/结果）、视频连播流**，见 §11。
>   这一批同时**推翻了第一批的一个结论** —— 点赞与收藏**不是** toggle，见 §11.1。
>
> **所有结论都标注了证据来源**（抓包序号 `seq` = 文件名前缀 `[N]`）。
>
> 抓包时间：`F:\catch` 2026-12-05 16:48:31 ~ 16:49:58（UTC+8）；
> `F:\catch1` 2026-12-08 15:29 ~ 15:30（UTC+8）。

---

## 1. 一条推荐流的完整生命周期

App 冷启动到「推荐流里的某条内容被点赞/收藏/评论」的全部请求，按时间顺序：

| # | seq | 请求 | 作用 |
|---|-----|------|------|
| 1 | 195 | `GET /api/v1/im/login-sign` | IM 登录票据（长连接用，与内容无关） |
| 2 | 203 | `GET /api/v1/rn/version/check` | RN 热更检查 |
| 3 | 205 | `GET /api/v1/sticker-category/list` | 表情包清单（评论/正文里的 `emoji` / `sticker` 靠它换真图） |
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
| `viewKind` | `1`/`2`/`3` | 1=视频 2=图片帖（图集）3=文字帖（正文可含 image 块）；决定媒体展示方式 |
| `title` | `"包臀裙好显小肚子"` | 标题（纯文字帖可能为空） |
| `cover` | `{…}` | 封面图（见下） |
| `imageList` | `[…]` | `viewKind=2` 图片帖图集（最多看到 9 张）；视频帖也可能带封面元数据。官方 Web 首页在 `viewKind=3` 列表项有 `imageList` 时也会将其作为卡片预览；详情正文图片仍以 `document` 原顺序为准 |
| `videoList` | `[…]` | 视频（`viewKind=1` 时有值） |
| `document` | `{…}` | 正文富文本，含正文内图片块（**列表页通常为空**，详情页才有） |
| `caption` | `[]` | 图注/正文摘要；官方 Web 信息流可返回 `text` / `newline` 片段供卡片显示两行摘要 |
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

#### 3.1 块类型（`blockMap[*].kind`，已按 263 篇正文 / 114 条评论抓包核实）

| `kind` | 出现次数 | 载荷 | 说明 |
|--------|---------|------|------|
| `text` | 384 | `text: { kind, inlineElements[] }` | 段落。`text.kind` 见下文，值通常是 `"body"` |
| `image` | 98 | `image: { … }` | **与 `FeedImage` 同构**（`url` / `id` / `width` / `height` / `infos[]` / `description`），可直接复用 `preferredImageUrl`。⚠️ 块里的 `image.infos` **实测是空数组**，只有原图地址；尺寸档位要靠 `item.imageList` 里同 id 的那份补（见下） |
| `horizontalLine` | 4 | `{"kind":"4"}` | 分隔线，**没有任何其它字段** —— 别把它建模成必填结构。`kind` 见过 `"2"` / `"4"` 两档，只是样式编号，语义相同；前端渲染成 `<hr>`（`documentRuns` 产出 `kind: "rule"` 的空片段） |

> 评论里的 document **只有 `text` 块**（96 text / 46 emoji / 4 sticker / 19 link 行内元素，
> 没有 `at`、没有块级图片）。

##### 3.1.1 ⚠️ 正文块里的 `image` **必须渲染**（2026-12-19 修正）

`imageList` 的存在本身不能判断帖子类型：图片帖（`viewKind=2`）将其作为图集，
文字帖（`viewKind=3`）的正文也可能有 `image` 块及对应图片元数据。
因此卡片/详情图集必须由 `viewKind` 决定；正文图片始终由 `document` 的 `image`
块按原文顺序渲染，不能因为 `imageList` 里也有图片而从正文删除或挪入图集。

实测帖子 `6104794`（「向渊行」干员头像征集）的「结果公示」段落中，
「【创作之星奖】/【人气之星奖】/【幸运参与奖】」之后的三张获奖名单图
位于 `document` 的 `image` 块中。`documentRuns` 保留这些块并按块顺序插入正文，
同时用 `item.imageList` 的 `infos` 补全块内缺失的 CDN 尺寸档位
（块内 `infos` 为空时只能取原图，可能达到几 MB）。

实测该帖的块顺序（46 段）：`image`(封面) → 36 body → 5 heading1 → 1 heading2
（`结果公示`）→ 3×`image`（三张名单图）→ 4 body，**与官方网页版逐段一致**。

#### 3.2 行内元素（`inlineElements[*]`）

`kind` 必有，其余**样式键全部可选**（服务端只在非默认值时才下发，共观察到 9 种
键组合，唯一保证存在的是 `kind` + 该 kind 对应的载荷）：

| `kind` | 载荷 | 示例 |
|--------|------|------|
| `text` | `text: { text }` | `{"bold":true,"kind":"text","text":{"text":"这下看懂了"}}` |
| `emoji` | `emoji: { id, text }` | `{"emoji":{"id":"skland_emoji__Wupa_call","text":"加油"}}` |
| `sticker` | `sticker: { id, text }` | `{"sticker":{"id":"cls&skd-1__cls&skd-1_13","text":"干杯"}}` |
| `link` | `link: { link, text }`，**`text` 是裸字符串** | `{"bold":true,"kind":"link","link":{"link":"skland://tag?id=1653","text":"#蘑菇清点大作战"}}` |
| `at` | `at: { id, text }` | `{"at":{"id":"5450726","text":"冥龙之影"}}` |

样式键（全部可选，`bool` 型缺省即 `false`）：`bold` / `italic` / `strikeThrough` /
`underline` / `color`。

`color` 实测取值只有 4 个：`#222222`（130 次，正文默认色）、`#FA6E5A`（15）、
`#46AAFA`（5）、`#90C208`（1）。**`#222222` 在深色主题下必须丢弃** —— 它服务端
硬编码的正文色，照搬会让深色界面上的整段文字变成黑色（前端 `isNeutral(color)`
负责这一层）。

`link.link` 的 scheme 有 5 类：`https://act.skland.com/…`（活动页）、
`https://www.skland.com/article…`、`skland://tag?id=1653`（话题）、
`https://endfield.hypergryph.com/…`、`bilibili`（B 站跳转）。

> ⚠️ **`link.text` 是裸字符串，不是 `{ "text": … }`** —— 这是整份文档里唯一与
> `emoji` / `sticker` / `at` 不一致的载荷形状，前后端都单独为它写了一条分支。
>
> 影响面：263 篇正文里有 **40 篇**只由 sticker / emoji 组成（旧实现只读
> `kind === "text"` 的块，这些内容整篇渲染为空）。前端因此改用 `documentRuns`
> 把五种行内元素统一成 `FeedInlineRun`，见
> `docs/reference/frontend/types_locales_styles.md`。

###### `emoji` / `sticker` 的图片地址（2026-12 已接入）

`id` 是贴纸清单里的资源标识，图片地址 = 该分类的 `cdn` + `"/"` + 图片的 **`path`**
（**不是** `id` / `name`；`path` 是内容哈希 `e9bd….webp`，`id` 是业务标识
`endfield_collab_4__endfield_collab_4_01`，只有前者在 CDN 上存在）。

清单来自 `GET /api/v1/sticker-category/list`（无参、无鉴权、响应带
`access-control-allow-origin: *`），`data.list` 33 个分类 + 独立的 `data.emoji`
35 张，共 **557 张**；抓包出现过的 37 个 id **全部命中**，不需要兜底路径。
前端实现见 `docs/reference/frontend/utils_services_b.md` 的 `stickerAssets.ts` 一节。

---

## 4. 评论 `GET /api/v2/comment/list-by-item`

```
GET /api/v2/comment/list-by-item
    ?itemId=6540057&sortType=hot&pageToken=&pageSize=10&listId=<uuid>
```

| 参数 | 实测 | 说明 |
|------|------|------|
| `itemId` | `6540057` | 内容 ID |
| `sortType` | `hot` / `new` | 热度 / 最新排序。⚠️ **只有这两个值可用**：传 `time` / `latest` 会 400 `parsing field "sortType": … is not a valid value` |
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
- `subComments` 在抓包中 4 页全为空 → **楼中楼明细不在这个接口里**（见 §4.1）。

#### 4.1 楼中楼（回复明细）：`GET /web/v1/comment/list-by-topic`

父评论只带**计数**（`commentRts.commented`），回复明细要走**网页版**端点：

```
GET /web/v1/comment/list-by-topic
    ?parentId=21440411&parentKind=comment&sortType=3&pageToken=&pageSize=10&listId=<uuid>
```

| 参数 | 实测 | 说明 |
|------|------|------|
| `parentId` | `21440411` | **父评论 id**（不是帖子 id） |
| `parentKind` | `comment` | 取某条评论的回复；`item` 才是取某条内容的评论 |
| `sortType` | `3` | 官方枚举 `OLD`（按时间正序）。`sortType=1/2` 也可用但结果为空 |

回包是**另一种信封**（与 App 的平铺结构不同）：

```jsonc
{ "code": 0, "message": "OK", "data": {
  "list": [{
    "meta": {                       // 评论本体 + 作者 + 计数
      "comment": { "id": "21459115", "level": 2, "parentId": "21440411",
                   "parentUserId": "2471953058762",
                   "replyToSubCommentId": "0", "replyToSubCommentUserId": "0",
                   "format": "{\"data\":[{\"alignment\":1,\"contents\":[…],\"type\":\"paragraph\"}],\"version\":0}",
                   "textSlice": [{ "id": "0", "c": "好可爱，老师可以求原图吗" },
                                 { "id": "1", "c": "[爱你]" }],
                   "linkSlice": [], "atSlice": [], "imageListSlice": [],
                   "caption": [{ "id": "0", "type": "text" }, …] },
      "user": { "id": "7285646044635", "nickname": "自信且躺平111", … },
      "commentRts": { "liked": "0", "commented": "0" },
      "state": { "like": false, "collect": false },
      "userRelation": { … },
      "replyToUser": { … }          // 「回复给谁」（部分条目才有）
    },
    "subMetas": []                  // 该回复下的子回复
  }],
  "pageToken": "", "pageSize": 10, "hasMore": false, "header": {} } }
```

⚠️ **正文用旧版 `format` + `textSlice` 表达**，与 App 的 `document.blockMap`
不是同一套结构：

| 字段 | 说明 |
|------|------|
| `format` | JSON 字符串：`{"data":[{"alignment":1,"contents":[{"contentId":"0","type":"text"}],"type":"paragraph"}],"version":0}`。**行内类型是字符串**（`"text"` / `"link"` / `"mention"` / `"emoji"` / `"sticker"` / `"image"`），**不是**数字枚举 —— 早先按数字解析会让整条回复渲染成空白 |
| `textSlice` | `[{ id, c }]`：按 `contentId` 引用的**纯文案**。表情就是这里的「`[爱你]`」占位（零宽字符 + 方括号 + 文案），**无法反推贴纸 id**，只能按文本显示 |
| `linkSlice` / `atSlice` | 同上，按 `contentId` / `linkId` 引用 |
| `imageListSlice` | 该条回复的**附件**（与 App 的 `comment.images` 同义） |
| `caption` | 纯文本摘要（`{type:"text",id}` / `{type:"newline"}`），搜索/摘要用 |

实测该帖首楼 `21440411` 的 `commentRts.commented = "3"`，该端点返回 **3 条**
（`21459115` / `21459487` / `21462506`），与计数一致。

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
| 1 | ~~取消点赞~~ | ✅ **已解决**（`F:\catch1` seq 182）：独立端点 `action/item/cancel-like` | — |
| 2 | ~~取消收藏~~ | ✅ **已解决**（`F:\catch1` seq 185）：独立端点 `action/cancel` | — |
| 3 | `action/trigger` 的 **action 码表** | `21 = 收藏内容`、`41 = 收藏合集`；其余码仍未验证 | 不猜测转发等操作码 |
| 4 | ~~关注 / 取关 / 拉黑~~ | ✅ 关注 / 取关见 §14；网页版拉黑用 `relation/change` kind 3/4，见 §15 | — |
| 5 | ~~评论点赞~~ | ✅ 网页版 `action/trigger` / `action/cancel`，action=11，见 §15 | — |
| 6 | ~~回复评论（楼中楼）~~ | ✅ 读取见 §4.1；网页版 `comment/post` 支持 level=2，见 §15 | — |
| 7 | ~~删除自己的评论~~ | ✅ 网页版 `comment/del`，见 §15 | — |
| 8 | ~~关注流 / 版区流~~ | ✅ 关注流见 §14.1；网页版版区流 `GET /web/v2/home/index`，见 §15 | — |
| 9 | **`sortType=2`（热榜）** | 未验证 | 版区内切换排序 |
| 10 | ~~富文本块/行内类型~~ | ✅ **已解决**（`F:\catch` 263 篇正文 + 114 条评论）：块 `text`/`image`/`horizontalLine`，行内 `text`/`emoji`/`sticker`/`link`/`at` 全部核实，见 §3.1、§3.2 | — |
| 10b | ~~**正文内 `image` 块的渲染**~~ | ✅ **已解决**（2026-12-19）：`documentRuns` 保留 `image` 块并按块顺序插进正文（此前跳过 → 「结果公示」整段消失），见 §3.1.1 | — |
| 11 | ~~视频播放（HLS）~~ | ✅ **已接入 hls.js**（`components/ui/hls-video.tsx`） | 可选：确认 `auth_key` 过期后的表现 |
| 12 | **楼中楼翻页** | 明细已能取（§4.1），但 `sortType=3` 时该帖 3 条一次取完、`hasMore=false`；**翻页游标未验证** | 找一条回复超过 10 条的帖子展开 |
| 13 | **`list_id` 复用规则** | 是否必须每次新 UUID | 对照多次刷新的抓包 |
| 14 | **未登录（无 cred）能否读推荐流** | 决定是否必须绑账号 | 退出登录后刷一次首页 |
| 15 | **`xsm` / `wtoken` 是否必需** | 当前实现没发也能用，但可能有风控降级 | 对照服务端返回 `code != 0` 的场景 |
| 16 | **`search/item` 的 `sortType` 码表** | 只验证了 `1`（综合排序） | 搜索结果页切「最新 / 最多点赞」 |
| 17 | **`search/item` 的 `viewKind` 过滤** | 只验证了 `0`（不限） | 切「视频 / 图片 / 文字」筛选 |
| 18 | **`search/hot` 的 `icon` 码表** | 只见到 `1`（普通）与 `2`（活动/专题），第 3 种可能存在 | 多刷几次热词 |
| 19 | **`user/item/list-v2` 的作品分类** | 只能拉「全部作品」，拉不到「专栏 / 视频 / 收藏」分栏 | 在主页点「专栏」「视频」等 Tab |
| 20 | ~~「关注」Tab 的信息流~~ | ✅ **已解决**（2026-12-19）：`GET /api/v2/feed/index`，见 §14.1。另有 `GET /api/v1/relation/list` 给**关注/粉丝用户列表**（见 §14.2） | — |
| 21 | `relation/change` 的完整 `kind` 码表 | 已知 `1/2` 关注/取关，网页版 `3/4` 拉黑/移除黑名单；粉丝回关、特别关注仍未知 | 回关粉丝、特别关注 |
| 22 | **`video/rec/index` 的其余参数** | 只验证了 `startId` / `pageSize` / `sourcePage=rcmd` / `listId`；`sourcePage` 的其它取值未知 | 从「版区」「搜索」里进视频连播 |
| 23 | **`video/rec/index` 的终止条件** | 抓包里 `hasMore` 一直为 `true`，不知何时到底 | 连播很多条直到服务端返回 `hasMore=false` |
| 24 | **评论点踩 / 举报** | 未出现 | 举报一条内容 |

> **写操作限制**：重发（repost）动作码与举报接口没有从官方网页 bundle 或抓包中确认，
> 因此不实现、不推测。下列 §15 的网页版写接口来自官方网页 bundle；除表中明确标注的
> 既有抓包行为外，不等同于真实账号端到端写入验证。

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

---

## 11. 第二批抓包（`F:\catch1`，2026-12-08）：作者主页 / 关注 / 搜索 / 连播

这一批抓包补上了第一批缺的四块：**作者主页**、**关注/取关**、
**取消点赞/取消收藏的真实端点**、**搜索**，外加一个之前没见过的
**视频连播流**。

### 11.1 ★ 更正：点赞 / 收藏**不是** toggle，各有独立端点

第一批只录到正向操作，当时按「同一个端点再调一次即取消」实现。第二批抓包
证明这是错的 —— 用户点了赞又取消、点了收藏又取消，形成两对**不同端点**：

| 操作 | seq | 端点 | body |
|------|-----|------|------|
| 点赞 | 180 | `POST /api/v1/action/item/like` | `{"itemId":"6542209"}` |
| **取消点赞** | 182 | `POST /api/v1/action/item/cancel-like` | `{"itemId":"6542209"}` |
| 收藏 | 183 | `POST /api/v1/action/trigger` | `{"action":21,"objectId":"6542209"}` |
| **取消收藏** | 185 | `POST /api/v1/action/cancel` | `{"action":21,"objectId":"6542209"}` |

四个响应都只有 `{"code":0,"message":"OK"}`，不含新计数。

> **实现影响（已改）**：`FeedService::set_like` / `set_collect` 都收一个显式的
> `on: bool`，由后端选端点。旧的 toggle 语义在「请求失败后重试」时会翻错方向
> （界面显示已赞、服务端却是未赞），定向端点没有这个问题。

### 11.2 关注 / 取关 `POST /api/v1/relation/change`

| seq | body | 含义 |
|-----|------|------|
| 173 | `{"kind":1,"userId":"1101208"}` | **关注** |
| 178 | `{"kind":2,"userId":"1101208"}` | **取关** |

- 响应 `{"code":0,"message":"OK"}`。
- `userId` 是**森空岛社区用户 ID**（`user.id`），不是 `imUid`。
- 其它 `kind` 码（粉丝回关 / 拉黑 / 特别关注）**未验证**。
- 关注后用 `user/center` 复查可见 `relation.follow` 变 `true`、`userRts.fans` +1
  （seq 162 → 175：`16389` → `16390`）。

### 11.3 作者主页 `GET /api/v1/user/center?uid=<uid>`

seq 162（关注前）/ 175（关注后）。

**响应结构**（注意真正的数据在 **`data.userInfo`** 下，不是 `data` 本身）：

```jsonc
{
  "code": 0, "message": "OK",
  "data": {
    "gameplatList": [], "gameCardList": [],
    "userInfo": {
      "user": {
        "id": "1101208", "nickname": "老黄酥糖",
        "profile": "全平台同名：@老黄酥糖",
        "avatar": "https://bbs.hycdn.cn/image/2025/08/02/….png",
        "avatarCode": 200116, "backgroundCode": 1,
        "isCreator": true, "identity": 1, "kind": 1,
        "latestIpLocation": "浙江", "gender": 0, "birthday": "828806400",
        "hgId": "",
        "creatorIdentifiers": [
          { "id": 7, "name": "COSER",
            "description": "cosplay类内容作者…", "status": 1, "applicable": 0 }
        ],
        "scoreInfoList": [
          { "gameId": 1, "level": 8, "score": 43401, "gameName": "明日方舟",
            "iconUrl": "…/LV8.webp?v=1", "levelUrl": "…/Lv8.webp", "checkedDays": 0 },
          { "gameId": 3, "level": 6, "gameName": "明日方舟：终末地", … },
          { "gameId": 2, "level": 0, "gameName": "来自星尘", … }   // level 0 = 没玩过
        ]
      },
      "userRts": {                    // ★ 全部是字符串
        "liked": "238879", "collect": "193", "comment": "118",
        "follow": "24", "fans": "16389", "black": "0", "pub": "0"
      },
      "relation": { "follow": false, "fans": false, "black": false,
                    "blacked": false, "blocked": false, "fansAtTs": 0 },
      "background": { "id": 3, "url": "https://bbs.hycdn.cn/…png", "resourceKind": 1 },
      "share": { "link": "https://www.skland.com/profile?id=3096448150974" }
    }
  }
}
```

**字段陷阱**：

1. `userRts` 的键与内容侧的 `itemRts` **不同** —— 这里是 `collect` / `comment`，
   内容那边是 `collected` / `commented`。直接套复用会静默拿到 0。
2. 发布数的服务端字段名是 **`pub`**（Rust 关键字），模型里必须
   `#[serde(rename = "pub")]`。
3. `share.link` 里的 `id=` 是 **`imUid`**（`3096448150974`），不是 `user.id`
   （`1101208`）—— 拿它去请求 `user/center` 会查不到人。
4. `data.userInfo` 里还有 `privacy` / `userSanctionList` / `im` / `entries`
   等一大堆与本应用无关的内容，模型整体 `#[serde(default)]` 忽略即可。

### 11.4 作者作品列表 `GET /api/v2/user/item/list-v2`

```
GET /api/v2/user/item/list-v2?userId=1101208&pageToken=&pageSize=10
```

seq 164（第 1 页）/ 176（关注后再刷）。

| 参数 | 实测 | 说明 |
|------|------|------|
| `userId` | `1101208` | 作者的用户 ID |
| `pageToken` | `""` / `NjQ1NDY4MSMxNzkzODYwNzQz` | **不透明字符串**（不是 `"2"` `"3"`），原样回传 |
| `pageSize` | `10` | ⚠️ **硬上限 10**，不是推荐流的 20 —— 见下方警告 |

> ⚠️ **`pageSize` 只能给 10（2026-12-10 实测事故）**
>
> 传 `pageSize=20` 时服务端返回 **HTTP 400 + `{"code":10001,"message":"参数错误"}`**，
> 作品列表整页全空，而 `user/center`（资料）不受影响 —— 表现正是「主页打开了，
> 资料/头像都有，作品区空空如也」。app 日志（2026-12-09 00:25）里连打 8 次、
> 每次都是 400。与 `search/item` 同一个坑：**这两个接口都不接受推荐流的 20**。
> 后端 `USER_ITEMS_PAGE_SIZE_MAX` / 前端 `USER_ITEMS_PAGE_SIZE` 都已夹到 10。

**与推荐流的差别**：

- **没有** `list_id` 会话参数；
- 条目额外带 `game` / `cate` 两个内联引用：
  `"game": {"gameId":3,"name":"明日方舟：终末地"}`、
  `"cate": {"id":33,"name":"明日方舟：终末地"}`；
- 其余字段（`item` / `user` / `tags` / `itemRel` / `userRel` / `itemRts` /
  `itemConfig`）与推荐流**完全一致** —— 所以前端可以直接复用同一套卡片。

### 11.5 搜索

#### 11.5.1 热词 `GET /api/v1/search/hot?gameId=999`

seq 196。`gameId=999` 表示**全部游戏**（注意：推荐流的「全部」是 `0`，
搜索热词是 `999`，两者不能混用）。

```jsonc
{"code":0,"message":"OK","data":{"list":[
  {"keyword":"星星不愿入睡","icon":1},
  {"keyword":"莫菲丝","icon":1},
  {"keyword":"穿越甚大蘑境与你相逢","icon":1},
  {"keyword":"小刻","icon":1},
  {"keyword":"卫戍协议","icon":2}
]}}
```

`icon`：`1` = 普通热词，`2` = 活动/专题（官方客户端用不同底色区分）。
其它取值**未验证**。

#### 11.5.2 联想 `GET /api/v1/search/suggestion?keyword=<kw>`

seq 202（`keyword=wei`，返回空）/ 203（`keyword=%E5%8D%AB%E6%88%8D%E5%8D%8F%E8%AE%AE`
= 卫戍协议，也返回空 —— 说明这个接口在抓包时没有命中语料）。

```jsonc
{"code":0,"message":"OK","data":{"list":[]}}
```

- `list` 是**裸字符串数组**，不是对象数组。
- 中文关键词必须百分号编码；跳过编码会直接 400 或签名对不上。
- 抓包里两次都返回空列表，所以**非空响应的形状是推断的**
  （`{"list": ["…"]}`）—— 实现已按这个形状解析，但未经实测。

#### 11.5.3 结果 `GET /api/v2/search/item`

```
GET /api/v2/search/item
    ?gameId=0&cateId=0&viewKind=0&origin=0&sortType=1
    &pageToken=&pageSize=10&keyword=%E5%8D%AB%E6%88%8D%E5%8D%8F%E8%AE%AE
    &list_id=3cb52555-ad30-4d35-92ce-dda0625e1be5
```

seq 204（第 1 页）/ 215（第 2 页，`pageToken=2`）。

| 参数 | 实测 | 说明 |
|------|------|------|
| `gameId` | `0` | 0 = 全部游戏 |
| `cateId` | `0` | 0 = 全部分区 |
| `viewKind` | `0` | 0 = 不限；`1/2/3` 对应视频/图片帖/文字帖（**未验证**） |
| `origin` | `0` | 0 = 不限来源（其它值未验证） |
| `sortType` | `1` | 综合排序（其它值未验证） |
| `pageToken` | `""` / `"2"` / `"3"` | 小整数串（**与作者作品列表的不透明游标不同**） |
| `pageSize` | `10` | ⚠️ **硬上限 10**，不是推荐流的 20 —— 见下方警告 |
| `keyword` | 百分号编码的中文 | 编码后的串就是签名输入 |
| `list_id` | uuid | **下划线**（与推荐流一致，**不是**视频流的 `listId`） |

> ⚠️ **`pageSize` 只能给 10（2026-12 实测事故）**
>
> 传 `pageSize=20` 时服务端返回 **HTTP 200 + `{"code":10001,"message":"参数错误"}`**。
> 而这个 `10001` 与我们**没有请求参数问题**时的签到幂等码同值，早期被
> `classify_error` 归为 `Auth`，于是：换 cred（无效）→ 计入连续失败 →
> 连撞 5 次 → **全局熔断 120 秒**，签到、刷新账户、推荐流一起报
> `API requests are paused after 5 consecutive failures`。
>
> 现在两道防线：
> 1. `SearchRequest::to_query` 把 `page_size` 夹到 `SEARCH_PAGE_SIZE_MAX`(10)；
> 2. `api_health::is_bad_request_error` 识别「参数错误」类文案，归为
>    `ApiFailureKind::BadRequest` —— **不计入连续失败、不熔断、不重试、不换 cred**。
>
> 判据必须结合文案而不是只看码值：`10001 + 请勿重复签到` 仍是幂等成功。

响应结构与推荐流同构，多一个 `data.head` 聚合区：

```jsonc
{"code":0,"message":"OK","data":{
  "list": [ /* 与 FeedEntry 同构，无 game/cate */ ],
  "pageToken": "2", "pageSize": 10, "hasMore": true,
  "head": {
    "headlineList": [], "bannerList": [],
    "tagList": [ { "tag": {…}, "tagGameCateRelation": {…}, "tagRts": {…}, "relation": {…} } ],
    "userList": [], "characterList": [], "activityList": []
  }
}}
```

抓包里 `head` 除 `tagList`（1 个话题）外全是空数组 —— 用户/角色聚合区的形状
**未验证**，所以模型里 `head` 保留为原始 JSON。

### 11.6 视频连播流 `GET /api/v2/video/rec/index`

seq 126。这是「从一个视频接着往下自动播」的专用流（首批抓包里 seq 212 的
`abTestJson` 里 `VideoFeedEnable: true` 就是指它）。

```
GET /api/v2/video/rec/index
    ?listId=f57adf20-78d2-4889-9ffb-a37e932026b7
    &pageSize=10&sourcePage=rcmd&startId=6548299
```

| 参数 | 实测 | 说明 |
|------|------|------|
| `listId` | uuid | **驼峰**！与推荐流/搜索的 `list_id` 不是同一个参数名 |
| `pageSize` | `10` | — |
| `sourcePage` | `rcmd` | 来源页；其它取值**未验证** |
| `startId` | `6548299` | ★ **从哪条内容之后接着推**——是内容 id，不是数字偏移量 |

首屏不带 `startId`（抓包里就是 4 个参数）；后续翻页传**队尾那条的
`item.id`**。

**响应**：与 `rec/index` 同构（`list` / `pageToken` / `pageSize` / `hasMore` /
`track`），但条目**多一个 `hotComment`**（与 `/api/v2/item` 详情里那个同构）——
所以连播时可以直接把热评显示在旁边，不必额外请求详情。

> ⚠️ 抓包里 `hasMore` 一直是 `true`、`pageToken` 每页都变
> （`ChMxNzk2NzQzNzY1OTk4MzAxODA5EAo` → `NjQ1NDY4MSMx…`），
> **终止条件未验证**（见 §9 第 23 条）。

### 11.7 第二批抓包的其它观察

- **`xsm` / `wtoken` 仍然只在客户端发**，我们的实现依旧不发，读接口正常
  （与第一批结论一致）。
- 图片 CDN（`bbs.hycdn.cn`）依然不校验 Referer —— 但**本应用仍走
  `download_image` 代理**，因为 WebView 的 `<img>` 请求本来就不带 Referer。
- 视频 CDN 的 `auth_key` 依旧是 `<expire>-<signature>`，会过期。
- seq 176 与 164 是同一个 `user/item/list-v2`，中间隔了一次
  `relation/change`（seq 173/178）—— 对比可见作品的 `userRel.follow`
  从 `false` 变 `true`，**但作品条目本身的 `itemRel` 不受关注影响**。

### 11.8 第二批抓包文件索引（`F:\catch1`）

| seq | 内容 |
|-----|------|
| 95 / 188 | `rec/index`：两页推荐流 |
| 126 | ★ **`video/rec/index`**：视频连播流（10 项，条目带 `hotComment`） |
| 156 / 229 | `item`：详情 |
| 158 / 230 | `comment/list-by-item` |
| 162 / 175 | ★ **`user/center?uid=1101208`**（关注前 / 关注后） |
| 164 / 176 | ★ **`user/item/list-v2?userId=1101208`**（关注前 / 关注后） |
| 173 | ★ **`relation/change`** `{"kind":1}` = 关注 |
| 178 | ★ **`relation/change`** `{"kind":2}` = 取关 |
| 180 | ★ **`action/item/like`** |
| 182 | ★ **`action/item/cancel-like`** |
| 183 | ★ **`action/trigger`**（收藏，`action=21`） |
| 185 | ★ **`action/cancel`**（取消收藏，`action=21`） |
| 196 | ★ **`search/hot?gameId=999`** |
| 202 / 203 | ★ **`search/suggestion`**（两次都返回空 `list`） |
| 204 / 215 | ★ **`search/item`** 第 1 / 2 页 |
| 134~151 / 169~172 | `skland-vod.hycdn.cn`：HLS m3u8 + ts 分片 |
| 122~155 / 174 / 179 / 181 / 184 / 201 / 213 / 228 | data-lake 埋点批次（gzip） |
| 其它 (`sentry` / `jpush` / `cloudauth` / `fengkongcloud` / `geetest` / `easemob` / `qq` / `aliyuncs`) | 启动、推送、风控、IM、日志，与内容无关 |

## 12. 第三批抓包（`F:\catch2`，2026-12-15）：消息中心 / 收藏 / 合集

本批（seq 146–325，`Skland/2.6.0`）补上了三条此前完全缺失的产品线：
**消息中心**、**我的收藏**、**合集（Volume）**。三者都是社区（`/api/v1` +
`/api/v2`），与推荐流共用同一套 `call_skland_api` 签名与凭据。

### 12.1 消息中心：未读计数 `GET /api/v1/unread/count`

**无参数**（seq 309）。返回 `data` 顶层是一组分组的计数，每个分组要么是
「若干数字字段」，要么是 `{hasMore: bool}`：

```json
{
  "reminderUnreadCount":   { "liked": "0", "collected": "0", "replied": "0" },
  "systemMessageUnreadCount": { "hasMore": false },
  "notificationUnreadCount":  { "hasMore": false },
  "creatorMessageCount":      { "hasMore": false },
  "relationUnreadCount":      { "fans": "0" },
  "atUnreadCount":            { "at": "0" },
  "incomeMessageUnreadCount": { "hasMore": false },
  "notificationActivityUnreadCount":  { "hasMore": false },
  "notificationNewsCenterUnreadCount": { "hasMore": false },
  "total": "0"
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| `reminderUnreadCount.liked` / `.collected` / `.replied` | **字符串数字** | 收到赞 / 收藏 / 回复 |
| `relationUnreadCount.fans` | **字符串数字** | 新增关注 |
| `atUnreadCount.at` | **字符串数字** | @ 我的 |
| `systemMessageUnreadCount` / `notificationUnreadCount` / `creatorMessageCount` / `incomeMessageUnreadCount` / `notificationActivityUnreadCount` / `notificationNewsCenterUnreadCount` | `{hasMore: bool}` | **只给「有没有」，不给条数** |
| `total` | **字符串数字** | 未读总数 —— 首页角标只用它 |

> ⚠️ 计数全是**字符串**（`"0"`），前端必须走 `toCount()` 再参与运算。
> 后端模型用 `de_string_or_number` 反序列化，数字/字符串两种形态都能吃。

### 12.2 最新消息 `GET /api/v1/unread/latest`

与 §12.1 **完全同构**，只是每个分组额外带 `latestMessage`（seq 311）。
本应用用这个端点而不是 `count`：数字两者都有，但 `latest` 多给一条最新消息，
将来要在消息中心里展开「最新一条」时不必再发一次请求，**代价一样**。

`latestMessage` 的结构（`FeedUnreadMessage`）：

| 字段 | 类型 | 说明 |
|------|------|------|
| `id` | 字符串 | 消息 id |
| `kind` | 数字 | 消息类型（`kind_label()` 映射成可读名） |
| `title` / `content` | 字符串 | 标题 / 摘要 |
| `link` | 字符串 | 深链，见 §12.4 |
| `buttonLink` / `buttonText` | 字符串 | 可选的行动按钮 |
| `cover` | `{id,url,width,height}` | 封面，可能缺省 |
| `activityStartAtTs` / `activityEndAtTs` | **字符串数字** | 活动时间窗（秒） |
| `startAtTs` / `createdAtTs` | **数字** | ⚠️ 与上面两个**类型不同** |
| `isRead` | bool | 是否已读 |

### 12.3 活动中心 `GET /api/v1/notification/activity/list`

```
GET /api/v1/notification/activity/list?pageSize=20[&gameId=1|2|3][&pageToken=...]
```

seq 309 / 311 / 313 证明 `pageSize` 上限是 **20**（后端
`NOTIFICATION_PAGE_SIZE_MAX` 也夹到 20）。

```json
{
  "list": [
    {
      "notification": { "...": "见 §12.2 的 latestMessage 同构字段" },
      "assistant": {
        "id": "18",
        "nickname": "森空岛泰拉信使公署",
        "profile": "…",
        "avatarUrl": "…",
        "userId": "0"
      }
    }
  ],
  "pageToken": "eyJzdGF0dXMiOjAsInN0YXJ0QXR0cyI6…",
  "pageSize": 20,
  "hasMore": true
}
```

- **`assistant`** 是发布通知的运营账号：`18` = 森空岛泰拉信使公署（明日方舟）、
  `20` = 森空岛塔卫二勘测局（终末地）。官方账号的 `userId` 是 `"0"`。
- **`gameId` 不传 = 全部**。抓包里「全部」那个请求本来就没有该参数，
  所以本应用在 `gameId === 0` 时**不拼这个参数**（硬塞 `0` 会走进后端
  「有 gameId 才拼」的分支，反而可能出错）。
- `pageToken` 是 base64 的 JSON（`{"status":…,"startAtTs":…,"mailboxId":…}`），
  **原样回传**即可，不要解码重编码。
- 终止条件：`hasMore === false`。抓包里最后一页之后 `list` 为空且
  `hasMore` 为 `false`（两页就能翻完）。

### 12.4 通知里的深链形态

| 形态 | 例子 | 本应用如何处理 |
|------|------|----------------|
| 社区帖子 | `skland://detail?id=6563603` | 取 id → `get_skland_feed_item` 换完整条目 → 压入详情视图 |
| 网页 | `skland://web?url=https%3A%2F%2F...` | 解码 → 内置浏览器 |
| 站内帖子的**网页版** | `https://www.skland.com/article?id=6546879` | 取 `id` → 与「社区帖子」同一条分支（应用内详情） |
| 裸链接 | `https://...`（其它主机 / 其它路径） | 内置浏览器 |

解析逻辑在 `src/components/feed/feed-notifications-view.tsx` 的
`parseNotificationLink()`；取详情失败（帖子被删 / 无权限）时退回
`https://www.skland.com/article?id=<itemId>` 网页版，**不弹空壳详情**。

> **帖子网页版的识别规则**（`src/utils/textLinks.ts` 的 `sklandArticleId()`）：
> 主机必须是 `skland.com` 或其子域（`www.` / `game.` / 裸域），路径必须是
> `/article`（可带尾斜杠），查询串里的 `id` 必须是**纯数字**；`utm_*` 之类
> 分享参数不影响解析。任一条件不满足就退回内置浏览器 —— `/tag`、`/toolbox`
> 这些页面在本应用里没有落点，而 `id` 非数字时打开详情只会得到一个取不到
> 数据的空壳。
>
> 这条分支的**主要触发源不是通知**：简介类字段（`FeedUser.profile`、
> `volume.content`、账号页的 `SklandUserInfo.profile`）都是**纯字符串**，
> 用户会把帖子地址直接敲在里面。`ui/collapsible-text.tsx` 用
> `splitTextLinks()` 把 `http(s)` 片段渲染成可点按钮，点击经各视图的
> `onOpenLink` 转发到同一个 `openNotificationLink()`，于是「简介里贴的帖子
> 链接」和「消息里的帖子深链」走的是同一条路径。

> **正文里的链接（§3.2 的 `link` 行内元素）是另一套判定**：只有 `http(s)`
> 才渲染成可点按钮；`skland://tag?id=`（话题）与 `bilibili` 渲染成**不可点的**
> 主色文字 —— 应用内既没有话题页也没有 B 站页，做成可点却什么都不发生比
> 不可点更糟。见 `components/feed/feed-rich-text.tsx` 的 `LinkRun`。
>
> 可点的 `http(s)` **落点同样归一到 `openNotificationLink()`**（2026-12 加）：
> `feed-rich-text.tsx` 只把 href 透传给 `onOpenLink`，由页面层用
> `sklandArticleId()` 判定是不是站内帖子 —— 是就压入详情视图，不是才交给
> 内置浏览器。于是「正文里贴的 `skland.com/article?id=`」「简介里贴的同款
> 地址」「消息里的 `skland://detail?id=`」三类来源落到同一个页面，
> 区别只在入口。取详情失败时与通知那条路径一致，退回网页版而不是弹空壳。

### 12.5 我的收藏 `GET /api/v2/action/list?action=21`

```
GET /api/v2/action/list?action=21&subjectId=<uid>&pageToken=&pageSize=10
```

seq 235 / 296 / 301。返回的 `data` 与 `/api/v2/rec/index` **完全同构**
（`list` + `pageToken` + `pageSize` + `hasMore`，条目是标准
`{item,user,tags,itemRel,userRel,itemRts,itemConfig}`），所以原本的
`FeedCard` / 瀑布流 / 点赞 / 打开详情全部直接复用。

| 参数 | 说明 |
|------|------|
| `action` | **`21`** = 收藏内容（`41` 是收藏**合集**，别混用） |
| `subjectId` | 就是当前账户的 `userId` |
| `pageSize` | 保守取 **10**（见 §12.8 的上限差异） |

> ⚠️ 取消收藏走的是 `POST /api/v1/action/cancel` + `{"action":21,...}`
> （与第二批结论一致，见 §11.1 —— 点赞/收藏**不是** toggle）。

### 12.6 合集（Volume）

合集是「作者把多条作品整理成一本可翻的册子」，四个端点：

#### (1) 某人的合集列表

```
GET /api/v2/item/volume/list?userId=<uid>&pageToken=&pageSize=20
```

seq 246（空）/ 260（4 条）/ 302（空）。`pageSize` 上限 **20**。
`data` = `{list, pageToken, pageSize, hasMore}`，`list[]` 每项是
`FeedVolumeEntry`：

```json
{
  "volume": { "...": "见下表" },
  "user":   { "...": "标准 FeedUser" },
  "volumeRts": { "collected": "9", "viewed": "2286", "itemNumber": "6" },
  "volumeRel": { "collect": false },
  "topItems": []
}
```

`volume` 实测字段（seq 260 / 265）：

| 字段 | 类型 | 说明 |
|------|------|------|
| `id` | **字符串** | 19 位雪花 id |
| `title` / `content` | 字符串 | 标题 / 简介 |
| `cover` | `{id,url,width,height}` | ⚠️ `width` / `height` 是**数字**（与 `item` 封面的字符串不同），且**没有** `size` / `format` / `infos` |
| `avgHue` | 字符串 | 主色调 `"#a08eb7"`，无封面时可用它铺底 |
| `auditStatus` / `status` / `operationStatus` | 数字 | 审核 / 状态 |
| `createdAtTs` / `updatedAtTs` | **数字** | 与通知里的字符串时间戳不同 |
| `userId` | **字符串** | 作者 id |
| `items` | `[{itemId, createdAt}]` | **只有 id + 加入时间**，不含内容 |
| `Snapshots` | 数组 | ⚠️ **大写 S** —— Rust 模型必须 `#[serde(rename = "Snapshots")]`，前端字段名是小写 `snapshots` |
| `version` / `editVersion` | 数字 | 版本号 |

`volumeRts` 三个计数**全是字符串**：`collected` / `viewed` / `itemNumber`。

#### (2) 合集详情

```
GET /api/v2/item/volume/info?id=<volumeId>
```

seq 265。⚠️ **没有 `list` / `pageToken` 包装**：`data` 顶层直接是
`{volume, user, volumeRts, volumeRel, topItems}`。

#### (3) 合集内的条目

```
GET /api/v2/item/volume/items?volumeId=<id>&sortType=1&getAll=false&pageToken=&pageSize=20
```

seq 266（6 条）。与 `rec/index` **完全同构** → 直接复用瀑布流卡片与分页。

#### (4) 收藏 / 取消收藏合集

```
POST /api/v1/action/trigger   {"action":41,"objectId":"<volumeId>"}
POST /api/v1/action/cancel    {"action":41,"objectId":"<volumeId>"}
```

seq 273 / 274。⚠️ **`action=41` 是收藏合集，`action=21` 是收藏内容** ——
两者都返回 `{"code":0}`，混用不会报错，只会悄悄收藏错对象。所以后端把它们
分成 `ACTION_COLLECT_ITEM = 21` 与 `ACTION_COLLECT_VOLUME = 41` 两个常量，
前端也分成 `setSklandFeedCollect` 与 `setSklandVolumeCollect` 两个函数。

### 12.7 本批新增的四个 UI 页面

| 组件 | 触发器 | 数据来源 |
|------|--------|----------|
| `feed-notifications-view.tsx` | 首页头部铃铛 | §12.1 / §12.2 / §12.3 |
| `feed-collection-view.tsx` | 首页头部书签 | §12.5 |
| `feed-volume-view.tsx` | 作者主页「合集」Tab 里点一张卡 | §12.6 (2) + (3) |
| 作者主页新增的「作品 / 合集」Tab | — | §12.6 (1) |

四者都是**视图栈里的整窗页**（`flex min-h-0 flex-1 flex-col` +
`FeedViewHeader` 返回键），不是弹窗 —— 它们是「进入一个页面看列表」，
塞进弹窗会把列表压进一个框里。

### 12.8 ⚠️ `pageSize` 上限不统一（踩过的坑）

| 端点 | 上限 | 传超了会怎样 |
|------|------|--------------|
| `search/item` | **10** | `code=10001 参数错误`，整页空 |
| `user/item/list-v2` | **10** | 同上 |
| `action/list` | 保守 **10** | — |
| `item/volume/*` | **20** | 截断 |
| `notification/activity/list` | **20** | 截断 |
| `rec/index` | **20** | 截断 |

> 🔴 **失败会进熔断**：`code=10001` 计入失败计数，连续几次会让整个账号的
> API 停 **120 秒**（见 §9）。所以每个端点的上限都在前端写成具名常量
> （`COLLECTION_PAGE_SIZE = 10`、`VOLUME_PAGE_SIZE = 20`、
> `ACTIVITY_PAGE_SIZE = 20`），后端再各夹一道常量上限。

### 12.9 第三批仍未实现的端点

本批抓包里出现、但**尚未实现**（或未验证到稳定行为）的端点：

| seq | 端点 | 说明 |
|-----|------|------|
| 165 | `/api/v1/moderator/role` | 版主角色 |
| 184 | `/api/v1/pre-publish/info` | 预发布信息 |
| 185 | `/api/v1/app/version` | 应用版本 |
| 187 | `/api/v1/bulletins/list` | 公告列表 |
| 193 / 196 / 198 | `/api/v1/game/center/*` | 游戏中心三连 |
| 194 | `/api/v1/conf/resource` | 资源配置 |
| 195 | `/api/v1/action/attitude/conf` | 表态配置 |
| 197 | `/api/v1/preload/resource/list` | 预加载资源 |
| 247 / 301 | `/api/v2/action/collected-volume/list` | 收藏的**合集**列表（与「我的收藏内容」不同） |
| 295 | `/api/v2/comment/list-by-user` | 某用户的评论列表 |
| 305 | `/api/v1/game/toolbox` | 游戏工具箱 |

### 12.10 第三批抓包文件索引（`F:\catch2`）

| seq | 内容 |
|-----|------|
| 146 | `rec/index` 推荐流 |
| 235 / 296 / 301 | ★ **`action/list?action=21`**（我的收藏） |
| 246 / 260 / 302 | ★ **`item/volume/list`**（空 / 4 条 / 空） |
| 265 | ★ **`item/volume/info?id=2073977771318579200`** |
| 266 | ★ **`item/volume/items?volumeId=…`**（6 条） |
| 273 / 274 | ★ **`action/trigger` / `action/cancel`** `action=41`（收藏合集） |
| 309 | ★ **`unread/count`** |
| 311 | ★ **`unread/latest`** |
| 309 / 311 / 313 | ★ **`notification/activity/list`**（分页 + 按游戏筛） |

**样例数据**：抓包账号 `sciencekill`（uid **4718764**）；有收藏内容的 uid
**4257568**；合集作者 **448324**（凛舟poi），合集「干员一图流」
`volumeId = 2073977771318579200`。

---

## 13. 第二轮体验修复（2026-12-15）：没有新端点，全是读法修正

这一轮**没有新增任何后端命令或 HTTP 端点**。所有改动都是「数据一直拿得到，
但前端读错了/没读」。逐条记下来，避免以后又改回去。

### 13.1 `unread/count` 的 `total` 只算互动 —— 不能当角标来源

`GET /api/v1/unread/count`（以及 `unread/latest`）的响应里：

```json
{
  "reminderUnreadCount": { "liked": "0", "collected": "0", "replied": "0" },
  "systemMessageUnreadCount": { "hasMore": true, "latestMessage": { … } },
  "notificationUnreadCount": { "hasMore": true, "latestMessage": { … } },
  "creatorMessageCount": { "hasMore": true, "latestMessage": { … } },
  "relationUnreadCount": { "fans": "0" },
  "atUnreadCount": { "at": "0" },
  "notificationActivityUnreadCount": { "hasMore": true, "latestMessage": { … } },
  "notificationNewsCenterUnreadCount": { "hasMore": true, "latestMessage": { … } },
  "total": "0"
}
```

**`total` 是 0，但五个分组都 `hasMore: true` 且各有一条 `latestMessage`。**
也就是说 `total` 只统计互动提醒（赞 / 收藏 / 回复 / 粉丝 / @），系统消息、
创作消息、活动、资讯一条都不算。

后果：新账号（没有互动）的铃铛角标永不亮，进消息中心又只看到「暂时没有
新消息」—— 用户报的「消息中心空白没有获取到消息」正是这两个 bug 叠加。

修法（`src/types/feed.ts` 的 `unreadTotalCount()`）：

```
角标 = 互动 5 项之和 + 带 hasMore 的分组个数
```

分组不带宽高，按 1 计即可表达「那边还有没读的」。

### 13.2 `latestMessage` 的渲染规则

每个 bucket 的形状是 `{ hasMore, latestMessage? }`，`latestMessage` 字段见
`FeedUnreadMessage`。前端要按 `id` **去重**：seq 309 里
`notificationUnreadCount` 与 `notificationNewsCenterUnreadCount` 指向同一条
消息（`id` 都是 `"1149"`，标题都是「影拓丰碑：暴君武装」），不去重会出现
两张一模一样的卡片。

### 13.3 第三种深链：`skland://rn?moduleName=…`

之前只实现了两种：

| 形态 | 例子 | 处理 |
|------|------|------|
| `skland://detail?id=` | `skland://detail?id=6563603` | 映射到应用内详情视图 |
| `skland://web?url=` | `skland://web?url=https%3A%2F%2F…` | 交给内置浏览器 |
| `skland://rn?moduleName=` | `skland://rn?moduleName=AccountPendantEditor` | **本应用没有对应 RN 页面** |

第三种的 `moduleName` 实测有 `AccountPendantEditor`（头像挂件编辑）、
`Toolbox`（工具箱）。`Toolbox` 有网页版
（`https://game.skland.com/arknights/tools?header=0&gameId=<id>`），换出 URL
后交给内置浏览器；其余模块**返回 `null`**，卡片渲染成禁用态而不是打开 404。

### 13.4 搜索响应的 `head` 聚合区

`GET /api/v2/search/item` 除 `list` 外还有 `head`：

```json
{
  "headlineList": [], "bannerList": [], "tagList": [], "userList": [],
  "characterList": [
    {
      "cardId": 277,
      "kind": "arknightsCharacter",
      "character": {
        "id": "char_2013_cerber", "name": "刻俄柏", "subName": "Ceobe",
        "rarity": 5, "professionIcon": "…", "subProfessionName": "中坚术师",
        "characterKv": { "url": "…", "width": 1841, "height": 546, "format": "webp" },
        "link": "https://game.skland.com/arknights/operator/detail?header=0&id=char_2013_cerber"
      },
      "arknightsCharacter": { /* 与上面逐字段相同 */ },
      "list": [ { "kind": 3, "name": "游戏工具", "toolList": [ … ] } ]
    }
  ],
  "activityList": []
}
```

要点：

- **`character` 与 `arknightsCharacter` 是同一份数据的两个键**，读的时候优先
  前者、后者兜底。
- `characterKv` 是 **1841×546 的宽幅立绘**，比普通封面宽得多，不能套
  `coverAspect()` 那套封面比例。
- 字段**随关键词变化**：搜「刻俄柏」时只有 `characterList` 非空，其余五个
  全是 `[]`。所以前端必须逐个判空，全空时整块不渲染。
- `rarity` 是数字（0–6），用 `★` 重复绘制时要先夹到 `[0, 6]`。

Rust 侧 `FeedSearchPage.head` 是 `Option<serde_json::Value>` **原样透传**，
细化的类型只存在于前端（`FeedSearchPage` / `FeedSearchCharacter` 等）。

### 13.5 收藏列表的筛选只能在前端做

`GET /api/v2/action/list` 在抓包里**只出现过四个参数**：

```
action=21 & subjectId=<uid> & pageToken=<token> & pageSize=10
```

从来没有 `sortType` / `gameId` / `keyword` 的样本。所以：

> 🔴 **不要**给 `action/list` 加未验证的参数。传错拿到 `code=10001` 会计入
> 失败计数，整个账号的 API 停 **120 秒** —— 为了让列表排个序付这个代价
> 明显不划算。

收藏页的游戏筛选 / 排序（最新 / 最热）/ 关键词搜索**全部在已加载的 `items`
上用 `useMemo` 完成**，分页仍然走服务端。UI 上必须提示「显示 N / 已加载 M
条」，否则用户搜不到会以为收藏丢了。

### 13.6 关注：`relation/change` 没有返回值可读

`POST /api/v1/relation/change`（body `{"kind":1|2,"userId":"<uid>"}`，
`1` = 关注、`2` = 取关）只回 `{"code":0}`。既没有新关注状态，也没有新粉丝数。

所以关注必须是**乐观更新 + 失败严格回滚**。前端本地翻转就是唯一真相，请求
失败要翻回去，否则按钮显示「已关注」而服务端其实没记上。

另一个约束：**自己不能关注自己**，`authorId === userId` 时不要渲染按钮。

---

## 14. 第四批抓包（2026-12-19）：关注流 / 关注列表

这一批补上了前三批一直空着的第 8、20 条缺口：**「关注」Tab 的信息流**与
**关注 / 粉丝用户列表**。

来源不是抓包，而是**官方网页版的前端 bundle**（`https://www.skland.com/`
的 `skland-bbs` 主包，chunk `6479` / `3289` / `2921`）。里面的
`services/feed.ts` 与 `services/user.ts` 把端点与参数写得很清楚，再用
真实账号逐个验证。

### 14.1 ★ 关注流 `GET /api/v2/feed/index`

官方网页版的 `feed.getFollowFeedList`：

```js
S = function () {
  return w({ pageSize: e.pageSize, pageToken: e.pageToken })
}
```

`w` 就是 `GET /web/v2/feed/index`（App 端是 `/api/v2/feed/index`）。

| 参数 | 实测 | 说明 |
|------|------|------|
| `pageSize` | `10` | **上限 10** —— 传 11 返回 `code=10001 参数错误` |
| `pageToken` | `""` / base64 串 | 游标，**原样回传** |

**没有** `gameId` / `cateId` / `sortType` / `list_id`。

响应与 `rec/index` **逐字段同构**（`list[{item,user,tags,itemRel,userRel,
itemRts,itemConfig,…}]` + `pageToken/pageSize/hasMore`），所以前端直接复用
推荐流的卡片、瀑布流、点赞、收藏、详情 —— **不另写一套卡片**。

⚠️ 关注流的响应**没有** `track` 字段（推荐流有 `track.requestId`），
埋点会话标识在关注流里不存在。

实测（账号 `sciencekill`，uid 4718764）：

```
关注流: 10 条, hasMore=true, pageToken="ChMxNzk3NjkxMDQyNjA1MzAxNDM0EAo"
[关注] 6572301 by 阿郑本人 (viewKind=2, game=1)
[关注] 6570937 by 明日方舟终末地 (viewKind=3, game=3)
关注流第二页: 10 条, 与第一页重合 0 条
```

> ⚠️ **不要给关注流加 `gameId` / `cateId`**：实测服务端**照单全收但不生效**
> （返回的仍是全部分区的内容）。给用户一个「看起来能筛、其实不筛」的控件
> 比不给更糟。

### 14.2 ★ 关注 / 粉丝列表 `GET /api/v1/relation/list`

官方网页版的 `services/user.ts`：

```js
I = function (t) { return Jt("/web/v1/relation/list", t) }
E = function () { return I({ ...e, kind: Follow }) }   // getFollowUsers
k = function () { return I({ ...e, kind: Fan }) }      // getFanUsers
```

`kind` 码（官方枚举 `services/user.ts`）：

| kind | 含义 | 常量 |
|------|------|------|
| 1 | **我关注的人** | `RELATION_LIST_FOLLOW` |
| 2 | **关注我的人**（粉丝） | `RELATION_LIST_FAN` |
| 3 | **互相关注** | `RELATION_LIST_MUTUAL` |
| 4 | 黑名单 | 未实现 |

请求：

```
GET /api/v1/relation/list?kind=1&userId=<社区uid>&pageToken=&pageSize=10
```

#### 🔴 三条必须记住的坑

**1. `userId` 是「社区用户 id」，不是 imUid。**

| 来源 | 字段 | 实测值（同一账号） |
|------|------|-------------------|
| `/api/v1/user` | `data.user.id` | **4718764** ← 社区 id，要用这个 |
| `/web/v1/user` | `data.user.id` | **7345042541775** ← imUid，**不能用** |
| `generate_cred_by_code` | `data.userId` | 4718764 ← 社区 id（凭据存储键） |

把 imUid 传给 `relation/list` 会拿到 **`code=10001`**（实测）。
`user/center` / `user/item/list-v2` 等社区接口也都用社区 id。

> 本应用的账户 `user_id` 恰好就是社区 id（来自 `generate_cred_by_code`），
> 但**两个账号实测就不同**（`7345042541775` vs `4718764`），所以不能把
> 「恰好相同」当契约 —— 后端 `get_skland_relations` 显式查一次
> `/api/v1/user` 拿社区 id。

**2. `userId` 是必填。** 不带它服务端回 HTTP 400。

**3. `pageSize` 上限 10。** 传 20 同样 `code=10001`。

#### 响应结构

```jsonc
{
  "code": 0, "message": "OK",
  "data": {
    "list": [
      {
        "user": { "id": "913625", "nickname": "…", "avatar": "…", "…": "…" },
        "relation": { "follow": true, "fans": false, "black": false, "…": false },
        "userRts": { "follow": "19", "fans": "212" },   // ⚠️ 只有这两个键
        "im": { "imUid": "1574192920112", "noReminder": false }
      }
    ],
    "pageToken": "MTI0NzE2MDE=",   // base64
    "pageSize": 10,
    "hasMore": false
  }
}
```

⚠️ `userRts` **只有 `follow` / `fans` 两个键**，与 `user/center` 的
`userRts`（7 个键）**不是同一个结构**。直接套用会静默拿到 0。

⚠️ `user` 与内容列表里的 `user` **完全同构**，可以直接复用 `FeedUser`。

实测（账号 `sciencekill`）：

```
关注列表: 5 条, hasMore=false, pageToken="MTI0NzE2MDE="
[关系] 杭柒院长今天出院了吗 关注19 粉丝212 (我关注他: true)
[关系] 森空岛塔卫二勘测局 关注0 粉丝1256678 (我关注他: true)
[关系] 阿郑本人 关注30 粉丝251 (我关注他: true)
[关系] 终末地Delta机器人 关注2 粉丝921 (我关注他: true)
[关系] 明日方舟终末地 关注0 粉丝1943135 (我关注他: true)
粉丝列表: 0 条
```

### 14.3 「关注」Tab 与「关注列表」是两件事

官方网页版有**两个独立的页面**：

| 页面 | 路由 | 端点 | 内容 |
|------|------|------|------|
| 关注信息流 | `/follow` | `/api/v2/feed/index` | **内容**（我关注的人发的帖子） |
| 关注列表 | `/profile/follows` | `/api/v1/relation/list` | **用户**（我关注了谁） |
| 粉丝列表 | `/profile/fans` | `/api/v1/relation/list`（`kind=2`） | **用户**（谁关注了我） |

所以 EndProtocol 也分成两个视图：

- **「关注」Tab**（`media-feed.tsx` 的 `feedTab === "follow"`）→ 关注流，
  复用推荐流那套瀑布流；
- **「关注与粉丝」入口**（头部图标按钮）→ `FeedRelationView`，
  内部用分段胶囊切「关注 / 粉丝 / 互关」。

### 14.4 取关后**不**把那一行从关注列表里移除

`relation/change` 不返回新状态（见 §13.6），所以关注列表里的「已关注」
按钮是**乐观更新 + 失败严格回滚**。

但**成功取关后不移除那一行** —— 服务端的关系变更不影响「关注列表」这个
快照的语义（官方也不会因为取消关注就把人从列表里删掉）。移除会让整列
重排，用户反而看不出操作是否生效。改为把按钮翻回「关注」。

### 14.5 关注列表的版式：卡片网格，不是分隔线列表

官方网页版的 `profile/follows`（chunk `2921`）把关注对象排成**卡片网格**
（`follows__ToolList` + 卡片工具栏），不是带分隔线的列表。

EndProtocol 跟它：每一行是一张**真毛玻璃卡片**（视口内 `.lg-material`，真
`backdrop-filter`），与数据页的卡片（`GlassCard`）、post 页的正文卡/评论卡
同一档材质。视口外的行退回 `.lg-material-flat`（无模糊的半透明实底）以守住
「同屏 backdrop-filter ≤ 8」的性能预算 —— 详见
[ui_components.md](reference/frontend/ui_components.md) 的
`feed-relation-view.tsx` 一节。

⚠️ **不要用 `.lg-material-flat` 冒充毛玻璃**：它没有 `backdrop-filter`，透不出
背后的壁纸，用户看到的是「半透明纸片」。

### 14.6 Feed 的「固定账户」设置项

Feed 页的内容（点赞 / 收藏 / 关注态、关注流、消息中心）全是**森空岛账号**
相关的。多账户用户一旦选错号，点赞会落到别的账号上，而且**没有任何提示**
（服务端不会告诉你「这条是另一个号点的」）。

因此加了一个设置项：**固定 Feed 使用的账户**（配置键
`feed_pinned_account_id`，存森空岛社区用户 id）。

- 固定后，Feed 页**总是**用那个账户，不再受全局选中账户影响；
- 固定的那个账户被删除时**退回第一个可用账户**（而不是显示「还没有森空岛
  账户」—— 用户明明装着一堆可用账户）；
- 空串 = 不固定。

## 15. 网页版 Feed 扩展（官方 bundle）

这一节记录新增的网页版接口。端点与请求结构来自 `www.skland.com` 的前端 bundle；
代码统一经 `SklandService::call_skland_api` 签名。账号写入操作尚未逐个用真实账号
端到端验证，遇到服务端字段变化时应先重新核对 bundle，**不要根据相似接口猜字段或动作码**。

### 15.1 版区、话题与发现

| 功能 | 端点 | 请求 / 备注 |
|---|---|---|
| 版区配置 | `GET /web/v1/game` | `data.list[]` 提供 game 与 cates，顶层 `homeTabs`；游戏 / 分区 / 内容分类含图标与背景图，`bannerOnOff` / `headlineOnOff` / `billboardOnOff` 等开关为 `0/1` 数字，后端统一归一为布尔 |
| 推荐版区流（`kind=30`） | `GET /web/v2/rec/index` | 只传 `pageSize`、`listId`、`gameId` 与可选 `pageToken`；**不带** `sortType` / `cateId` |
| 其他分区流 | `GET /web/v2/home/index` | `pageSize`、`sortType`、`listId`、`gameId`、`cateId`、可选 `pageToken`；官方分区（`kind=100`）另传 `contentCategoryId` 且服务端固定 `sortType=2`；其余分区以 `cate.defaultSortType` 为默认排序（`1` 默认/推荐、`2` 最新发布、`4` 最新回复） |
| 话题详情 / 流 | `GET /web/v1/tag?id=` / `GET /web/v2/tag/index` | 话题流以 `tagId`、`sortType`、游标和 `listId` 分页；话题排序支持 `1` 热门 / `2` 最新发布 |
| 热门话题 | `GET /web/v1/tag/hot/list?gameId=` | 只读，按所选游戏获取 |
| 关注 / 取关话题 | `POST /web/v1/tag/relation` | body `{kind:1|2, tagId}` |
| 公告 / 直播 / 表态配置 | `/web/v1/bulletins/list`、`/web/v1/live/nav`、`/web/v1/action/attitude/conf` | 只读辅助数据；公告只传 `gameId` + `cateId`，仅在明确给出 `subkind` 时才附带 `subkind`（不再发送 `kind=0&subkind=0`） |

版区返回的分区 `kind`：`20` 普通论坛分区、`30` 推荐分区、`100` 官方分区。
公告列表项 `kind=1` 为无标题封面图类型（`cover` / `appCover` / `backgroundColor`），
`kind=2` 为带 `title` 的文字公告；版面按 `rank` 升序展示。分区内容分类
`contentCategories[]` 含 `id`、`name`、`icon`，用于官方分区的筛选条。

端侧材质：版区 / 话题视图的游戏侧栏、移动游戏页签、分区导航、游戏头图、直播条、
公告列表、热门话题、官方分类筛选、排序条与话题头统一使用 `.lg-material` 真模糊玻璃，
选中 / hover / 标签底走 `.lg-selected` / `.lg-hoverable` / `.lg-glass-interactive` /
`.lg-tag` 等统一状态类；瀑布流网格未虚拟化，卡片沿用 `.lg-material-flat` 以守住
「同屏 `backdrop-filter` ≤ 8」预算（详见 `styles/globals.css` 材质注释）。公告封面横条
是媒体卡片，不叠模糊层。

### 15.2 评论读写

评论分页使用 `GET /web/v1/comment/list-by-topic`，查询含 `parentId`、
`parentKind=item|comment`、`sortType`、`pageToken`、`pageSize`、`listId`；
只看楼主通过 `userId` 限定。楼中楼翻页期间复用同一个 `listId`。

```jsonc
POST /web/v1/comment/post
{
  "comment": {
    "parentId": "<item-or-comment-id>",
    "level": 1,                          // 回复评论为 2
    "format": "{\"version\":1,\"data\":[...]}",
    "textSlice": [{"id":"0","c":"正文"}],
    "atSlice": [],
    "linkSlice": [],
    "imageListSlice": []
  }
}
```

网页版评论正文用版本 1 的 `format` JSON 字符串与 slices，不是 App 评论写入接口的
`document`。回复评论使用 `level=2`，父评论 id 放在 `parentId`。评论图片走两阶段上传：
`POST /web/v1/oss/sts` 取得短时票据，再用票据返回的表单字段向指定 OSS 地址上传；
不要把 Skland 凭据附到对象存储请求。

行内元素与 slices 的对应关系（来自官方 bundle）：

| 类型 | 段落 `contents` 项 | 对应 slice / 说明 |
|---|---|---|
| 纯文本 | `{type:"text", contentId}` | `textSlice: {id, c}`；`contentId` 与 slice `id` 自增匹配 |
| 小表情（emoji） | `{type:"text", contentId}` | `textSlice` 写入 `[​文案​]`（方括号内带零宽字符 `\u200b`），服务端按文案识别 |
| 大贴纸（sticker） | `{type:"emoji", id:<贴纸 id>}` | 不带 `contentId` / slice；id 来自 `GET https://zonai.skland.com/api/v1/sticker-category/list`（`data.list` 为贴纸分类，`data.emoji` 为小表情，图片地址 `cdn + "/" + path`） |
| @ 提及 | `{type:"at", contentId}` | `atSlice: {id, c:<昵称>, u:<用户 id>}` |
| 图片 | — | 上传结果对象进 `imageListSlice`（最多 9 张；字段 `id` / `url` / `width` / `height` / `size` / `format`） |

@ 提及候选来自 `GET /web/v1/user/search?keyword=&kind=1&pageToken=&pageSize=`；
空关键词改用 `GET /web/v1/user/rec?kind=1&pageToken=&pageSize=`（官方 bundle 中与
`/web/v1/user/search` 同一模块，均固定 `kind=1`）。关键词最长 15 字，超出返回空列表。

图片上传结果由 `/web/v1/oss/sts` 票据（`uploadURL` / `method` / `addressURL` / `body`）
拼 multipart 上传得到，上传主机仅限 `.aliyuncs.com` 或 `bbs.hycdn.cn`；上传后返回
`{id, url: addressURL, width, height, size, format}`。评论提交允许只含 `format`（纯表情 /
@ 提及），此时 `text` 可为空，但仍受 500 字与最多 9 张图限制。

| 操作 | 端点 | 请求 |
|---|---|---|
| 删除评论 | `POST /web/v1/comment/del` | `{id}` |
| 置顶 / 取消置顶 | `POST /web/v1/comment/pin` / `POST /api/v1/comment/unpin` | `{id}` |
| 评论点赞 / 取消 | `POST /web/v1/action/trigger` / `POST /web/v1/action/cancel` | `{action:11, objectId}` |

置顶控件只对帖子作者显示；删除控件只对评论作者显示。举报接口未在 bundle 中确认，
不提供猜测实现。

### 15.3 表态、拉黑与作品管理

| 操作 | 端点 | 请求 / 备注 |
|---|---|---|
| 帖子表态 / 取消 | `POST /web/v1/action/item/like` / `/web/v1/action/item/cancel-like` | `{itemId, attitudeId}` / `{itemId}`；允许的态度 id 以配置接口为准 |
| 拉黑 / 移除黑名单 | `POST /web/v1/relation/change` | `{kind:3|4, userId}`；与关注/取关的 kind 1/2 分开 |
| 删除作品 | `POST /web/v1/item/del` | `{id}` |
| 搜索 | `/web/v2/search/item`、`/web/v2/search/walkthrough`、`/web/v1/search/user`、`/web/v1/search/tag` | item/guide 额外带 `viewKind`、`sortType`；页大小最大 10 |
| @ 提及候选 | `GET /web/v1/user/search`、`GET /web/v1/user/rec` | 均固定 `kind=1`；带 `keyword` / `pageToken` / `pageSize`（空关键词走 `rec`）；关键词上限 15 字 |
| 用户收藏内容 | `GET /web/v2/action/collected-items` | `userId`、`pageToken`、`pageSize`、`listId` |
| 创作列表 / 详情 | `GET /web/v2/creation/item/web-list`、`GET /web/v2/item?id=` | 列表按 `auditStatus` / `viewKind` 过滤 |
| 新建 / 更新作品 | `POST /web/v2/item/sub` / `POST /web/v2/item/upd` | 新建 / 更新的正文使用编辑器 document block-map 格式，含 `id`、`blockIds`、`blockMap`、`authorMap`、`version` |

本地草稿仅保存在应用本机；仅用户确认发布时调用作品写接口。当前编辑器只支持文字与
图文内容，标题最多 100 字、文字正文最多 20,000 字、图片最多 20 张；评论最多 500 字，
每条最多 9 张图。远端作品审核状态与用户权限由服务端决定。

