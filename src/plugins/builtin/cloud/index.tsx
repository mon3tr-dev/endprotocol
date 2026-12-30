import type { PluginContext } from "@/plugins/types";
import CloudPage from "./CloudPage";
import CloudSettingsPage from "./CloudSettingsPage";
import { startAutoSyncLoop } from "./syncStore";
import cloudIconUrl from "./icon.svg";

export const manifest = {
  id: "cloud",
  name: { zh: "云服务", en: "Cloud Services" },
  description: {
    zh: "EndProtocol Cloud 云服务：定时签到、档案托管与抽卡记录同步",
    en: "EndProtocol Cloud hosting: scheduled check-in, profile sync and gacha records",
  },
  version: "1.2.0",
  author: "mon3tr-dev",
  icon: cloudIconUrl,
  homepage: "https://github.com/mon3tr-dev/endprotocol-cloud",
  settingsPageId: "cloud-settings",
};

export const readme = `# 云服务

EndProtocol Cloud 的官方内置插件：连接托管实例或自建服务，提供云端定时签到、档案自动上传与抽卡记录同步。

## 功能

- **定时签到**：每天 UTC+8 08:00 为开启云端签到的角色签到，失败角色于 16:00 自动重试。
- **概览仪表盘**：环形图汇总今日签到与抽卡同步状态，点击下钻查看具体角色明细。
- **档案自动上传**：完成首次上传后，本地账号数据与云端不一致时自动上传；登录凭据等动态字段沿用云端已刷新的值，无结构差异时直接跳过，不再弹差异提醒。
- **抽卡记录实时同步**：设置页开启后，本地新增记录或账号变化即时触发同步，另有每 10 分钟后台兜底；一侧明显更新时新覆盖旧，双方分歧时弹窗由你裁决。
- **角色管理**：按游戏、状态与关键字筛选角色，单独开启或关闭云端签到。
- **独立设置页**：服务地址、账号偏好、上传授权与抽卡同步开关统一在「设置 → 插件设置」管理。
- **运行历史**：查看每日定时与重试任务记录及逐角色结果。

## 说明

- 数据处理协议只需同意一次，全文可在云端页面与设置页通过协议链接弹窗查看。
- 凭据只由桌面客户端在明确同意后上传，网页控制台不提供上传入口。
- 不支持手动签到，签到仅由服务端定时任务执行。
- 云端服务开源地址：https://github.com/mon3tr-dev/endprotocol-cloud
`;

export function apply(ctx: PluginContext) {
  // 后台循环：档案自动上传 + 抽卡实时/周期同步，无需打开云端页面。
  ctx.effect(() => startAutoSyncLoop());
  ctx.registerPage({
    id: "cloud",
    path: "/cloud",
    name: manifest.name,
    description: manifest.description,
    icon: cloudIconUrl,
    order: 120,
    games: ["endfield", "arknights"],
    component: CloudPage,
  });
  ctx.registerPage({
    id: "cloud-settings",
    path: "/cloud/settings",
    name: { zh: "云端服务设置", en: "Cloud Settings" },
    description: {
      zh: "服务地址、账号偏好、数据授权与抽卡同步策略",
      en: "Server address, account preferences, data consent and gacha sync policy",
    },
    icon: cloudIconUrl,
    kind: "settings",
    order: 121,
    games: ["endfield", "arknights"],
    component: CloudSettingsPage,
  });
}
