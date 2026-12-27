import type { PluginContext } from "@/plugins/types";
import CloudPage from "./CloudPage";
import cloudIconUrl from "./icon.svg";

export const manifest = {
  id: "cloud",
  name: { zh: "云端签到", en: "Cloud Check-in" },
  description: {
    zh: "EndProtocol Cloud 云端定时签到与数据同步",
    en: "Scheduled cloud check-in and data sync for EndProtocol Cloud",
  },
  version: "1.0.0",
  author: "mon3tr-dev",
  icon: cloudIconUrl,
  homepage: "https://github.com/mon3tr-dev/endprotocol-cloud",
};

export const readme = `# 云端签到

EndProtocol Cloud 的官方内置插件：连接托管实例或自建服务，在云端定时完成每日签到，并与本地数据同步。

## 功能

- **定时签到**：每天 UTC+8 08:00 为开启云端签到的角色签到，失败角色于 16:00 自动重试。
- **数据同步**：登录后比较本地与云端数据，出现差异时可选择覆盖云端或覆盖本地。
- **角色管理**：按游戏、状态与关键字筛选角色，单独开启或关闭云端签到。
- **自托管**：支持在插件页面配置并测试自己的 EndProtocol Cloud 服务地址。
- **运行历史**：查看每日定时与重试任务记录及逐角色结果。

## 说明

- 凭据只由桌面客户端在明确同意后上传，网页控制台不提供上传入口。
- 不支持手动签到，签到仅由服务端定时任务执行。
- 云端服务开源地址：https://github.com/mon3tr-dev/endprotocol-cloud
`;

export function apply(ctx: PluginContext) {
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
}
