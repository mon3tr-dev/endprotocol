import { useTranslation } from "react-i18next";
import { FeedCard } from "@/components/feed/feed-card";
import { SearchIcon, UsersIcon } from "@/components/icons";
import { ChevronDownIcon, ChevronRightIcon } from "@/components/ui/app-icon";
import { Img } from "@/utils/imageLoader";
import type {
  FeedEntry,
  FeedImage,
  FeedTag,
  FeedUser,
} from "@/types/feed";
import { guideSnapshot } from "@/data/guideSnapshot";
import { GUIDE_NOW_MS, GuideMarker } from "./shared";

function feedImage(id: string, url: string, description = ""): FeedImage {
  return {
    id,
    url,
    width: "1200",
    height: "1200",
    size: "0",
    format: "webp",
    kind: "image",
    description,
    infos: [],
    isAIGC: false,
  };
}

function feedUser(id: string, nickname: string, avatar: string): FeedUser {
  return {
    id,
    nickname,
    profile: "",
    avatarCode: 0,
    avatar,
    backgroundCode: 0,
    isCreator: false,
    status: 0,
    operationStatus: 0,
    identity: 0,
    kind: 0,
    latestIpLocation: "",
    moderatorStatus: 0,
    gender: 0,
    birthday: "",
    hgId: "",
    creatorIdentifiers: [],
    scoreInfoList: [],
  };
}

function feedTag(id: number, name: string): FeedTag {
  return {
    id,
    name,
    description: "",
    status: 0,
    cover: "",
    publishAtTs: 0,
    createdAtTs: 0,
    updatedAtTs: 0,
    kind: 0,
    bulletinStatus: 0,
    isGameEvent: false,
    defaultViewKind: 0,
  };
}

function makeEntry({
  id,
  user,
  gameId,
  title,
  caption,
  images,
  tags,
  liked,
  collected,
  comments,
  minutesAgo,
}: {
  id: string;
  user: FeedUser;
  gameId: number;
  title: string;
  caption: string;
  images: FeedImage[];
  tags: FeedTag[];
  liked: string;
  collected: string;
  comments: string;
  minutesAgo: number;
}): FeedEntry {
  const createdSec = Math.floor((GUIDE_NOW_MS - minutesAgo * 60_000) / 1000);
  return {
    item: {
      id,
      userId: user.id,
      gameId,
      cateId: 0,
      viewKind: 2,
      origin: 0,
      repost: 0,
      source: "",
      title,
      cover: images[0],
      imageList: images,
      videoList: [],
      caption: [{ kind: "text", text: caption }],
      tagIds: tags.map((tag) => tag.id),
      status: 0,
      operationStatus: 0,
      auditStatus: 0,
      modifiable: 0,
      createdAtTs: String(createdSec),
      updatedAtTs: String(createdSec),
      latestReplyAtTs: String(createdSec),
      firstIpLocation: "",
      latestIpLocation: "",
      moderatorRecommend: 0,
      downloadEnable: 0,
      publishedAtTs: String(createdSec),
      prePublishOn: false,
      thumbnail: images[0]?.url ?? "",
      isAIGCStatementOn: false,
      contentCategoryId: 0,
    },
    user,
    tags,
    itemRel: { like: false, collect: false },
    userRel: {
      follow: false,
      fans: false,
      black: false,
      blacked: false,
      blocked: false,
      fansAtTs: 0,
    },
    itemRts: {
      liked,
      collected,
      reposted: "0",
      commented: comments,
      attitudes: [],
    },
    itemConfig: { itemVisibility: 0, commentSubmission: 0 },
  };
}

/**
 * 森空岛社区（skland 模式）的静态模板：复刻 `pages/media-feed.tsx` 的
 * 左侧导航（logo / 搜索 / 账户 / 内容来源 / 游戏分区）与右侧帖子流，
 * 帖子卡片直接挂载真实的 `FeedCard layout="stream"`，图片全部来自本地快照。
 */
export default function GuideCommunity() {
  const { t } = useTranslation();
  const account = guideSnapshot.sklandAccounts[0];
  const secondAccount = guideSnapshot.sklandAccounts[1];
  const chars = guideSnapshot.endfield.chars;
  const efBanners = guideSnapshot.launcher.endfield.banners;
  const akBanners = guideSnapshot.launcher.arknights.banners;

  const userA = feedUser(
    account?.userId ?? "guide-user-01",
    account?.nickname ?? "凯尔希",
    account?.avatar ?? "",
  );
  const userB = feedUser(
    secondAccount?.userId ?? "guide-user-02",
    secondAccount?.nickname ?? "能天使",
    secondAccount?.avatar ?? "",
  );

  const endfieldLabel = t("media_feed_page.game_endfield");
  const arknightsLabel = t("media_feed_page.game_arknights");

  const entries: Array<{ entry: FeedEntry; gameLabel: string }> = [
    {
      gameLabel: endfieldLabel,
      entry: makeEntry({
        id: "guide-post-1",
        user: userA,
        gameId: 3,
        title: "终末地 60 级纪念，分享一下我的主力队伍",
        caption:
          "终于把主力队伍全部拉满了，顺便记录一下帝江号的宿舍布置。大家平时都怎么分配心情回复的？",
        images: [
          feedImage("g1-1", chars[0]?.illustration || chars[0]?.avatar || ""),
          feedImage("g1-2", chars[1]?.illustration || chars[1]?.avatar || ""),
          feedImage("g1-3", chars[2]?.illustration || chars[2]?.avatar || ""),
        ],
        tags: [feedTag(101, "明日方舟：终末地"), feedTag(102, "干员分享")],
        liked: "1286",
        collected: "342",
        comments: "64",
        minutesAgo: 128,
      }),
    },
    {
      gameLabel: endfieldLabel,
      entry: makeEntry({
        id: "guide-post-2",
        user: userB,
        gameId: 3,
        title: "新版本活动场景随手拍",
        caption: "这次的场景美术真的顶，随便截了几张都能当壁纸。",
        images: [feedImage("g2-1", efBanners[0]?.imageUrl ?? "")],
        tags: [feedTag(101, "明日方舟：终末地"), feedTag(103, "日常")],
        liked: "342",
        collected: "87",
        comments: "18",
        minutesAgo: 305,
      }),
    },
    {
      gameLabel: arknightsLabel,
      entry: makeEntry({
        id: "guide-post-3",
        user: userA,
        gameId: 1,
        title: "公招出了高资，记录一下",
        caption: "刷了一周终于出高资了，tag 选的是近卫 + 输出，结果还不错。",
        images: [
          feedImage("g3-1", akBanners[0]?.imageUrl ?? ""),
          feedImage("g3-2", akBanners[1]?.imageUrl ?? ""),
        ],
        tags: [feedTag(201, "明日方舟"), feedTag(202, "公开招募")],
        liked: "892",
        collected: "156",
        comments: "41",
        minutesAgo: 560,
      }),
    },
    {
      gameLabel: arknightsLabel,
      entry: makeEntry({
        id: "guide-post-4",
        user: userB,
        gameId: 1,
        title: "集成战略本月总结",
        caption:
          "这个月打了十几把，最顺的一把拿到了双结局。下个月准备试试更高难度的开局。",
        images: [feedImage("g4-1", akBanners[2]?.imageUrl ?? "")],
        tags: [feedTag(201, "明日方舟"), feedTag(203, "集成战略")],
        liked: "156",
        collected: "29",
        comments: "7",
        minutesAgo: 1460,
      }),
    },
  ];

  const noop = () => {};

  return (
    <div className="flex min-h-0 flex-1 gap-3 p-3 pb-28 sm:gap-4 sm:p-4 lg:p-6 wide:pb-8">
      <aside className="hidden w-56 shrink-0 flex-col gap-2 sm:flex lg:w-60 xl:w-64">
        <header className="shrink-0 px-2 pt-2">
          <img
            src="/assets/skland-logo.svg"
            alt="森空岛"
            decoding="async"
            className="h-auto w-full max-w-[138px]"
          />
        </header>

        <div className="lg-material feed-sidebar-panel lg-glass-interactive flex h-11 w-full shrink-0 items-center gap-3 rounded-2xl px-4 text-left text-sm font-medium text-foreground">
          <SearchIcon className="h-5 w-5 shrink-0" />
          {t("media_feed_page.search_action")}
        </div>

        <div className="lg-material feed-sidebar-panel relative z-20 shrink-0 rounded-2xl p-1.5">
          <div className="flex w-full items-center gap-2 rounded-xl px-2 py-1.5 text-left">
            <span className="block h-10 w-10 shrink-0 overflow-hidden rounded-full">
              <Img
                src={account?.avatar ?? ""}
                alt={account?.nickname ?? ""}
                className="h-full w-full object-cover"
              />
            </span>
            <span className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">
              {account?.nickname || t("media_feed_page.title")}
            </span>
            <ChevronDownIcon size={14} className="shrink-0 text-muted" />
          </div>
        </div>

        <section className="lg-material feed-sidebar-panel shrink-0 space-y-2 rounded-2xl p-2">
          <h2 className="px-2 text-[10px] font-semibold uppercase tracking-wide text-muted">
            {t("media_feed_page.feed_tabs_label")}
          </h2>
          <div className="flex flex-col gap-1">
            {[
              { label: t("media_feed_page.tab_recommend"), active: true },
              { label: t("media_feed_page.tab_follow"), active: false },
            ].map((tab) => (
              <span
                key={tab.label}
                className={`flex items-center rounded-lg px-2.5 py-2 text-xs font-medium ${
                  tab.active
                    ? "bg-primary/10 text-primary-text"
                    : "text-muted"
                }`}
              >
                {tab.label}
              </span>
            ))}
          </div>
          <div className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-muted">
            <UsersIcon className="h-3.5 w-3.5" />
            <span className="min-w-0 flex-1 truncate">
              {t("media_feed_page.tab_boards")}
            </span>
            <ChevronRightIcon className="h-3.5 w-3.5 opacity-70" />
          </div>
        </section>

        <section className="lg-material feed-sidebar-panel shrink-0 space-y-2 rounded-2xl p-2">
          <h2 className="px-2 text-[10px] font-semibold uppercase tracking-wide text-muted">
            {t("media_feed_page.game_filter_label")}
          </h2>
          <div className="flex flex-col gap-1">
            {[
              { label: t("media_feed_page.game_all"), active: true },
              { label: t("media_feed_page.game_arknights"), active: false },
              { label: t("media_feed_page.game_endfield"), active: false },
            ].map((opt) => (
              <span
                key={opt.label}
                className={`flex items-center rounded-lg px-2.5 py-2 text-xs font-medium ${
                  opt.active
                    ? "bg-primary/10 text-primary-text"
                    : "text-muted"
                }`}
              >
                {opt.label}
              </span>
            ))}
          </div>
        </section>
      </aside>

      <section
        data-guide="community-feed"
        className="relative flex min-h-0 min-w-0 flex-1 flex-col"
      >
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain scroll-touch">
          <div className="mx-auto w-full max-w-3xl pb-4">
            {entries.map(({ entry, gameLabel }) => (
              <div key={entry.item.id} className="w-full px-3 pt-3 pb-3">
                <FeedCard
                  layout="stream"
                  entry={entry}
                  gameLabel={gameLabel}
                  onOpen={noop}
                  onToggleLike={noop}
                  onToggleCollect={noop}
                  busy={false}
                />
              </div>
            ))}
            <p className="px-3 py-2 text-center text-xs text-muted/70">
              {t("media_feed_page.no_more")}
            </p>
          </div>
        </div>
      </section>

      <GuideMarker />
    </div>
  );
}
