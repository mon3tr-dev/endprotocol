import type { Account } from "@/utils/accountService";

/**
 * 账户是否属于《明日方舟：终末地》。
 *
 * 现有的仪表盘/签到/抽卡/角色数据等功能**全部只服务终末地**（按游戏分流的界面
 * 是后续工作），所以「自动选中账户」时必须优先终末地 —— 否则用户刚绑完一个
 * 明日方舟角色，当前账户被自动切成它，整个仪表盘会立刻全线报错。
 *
 * 用户手动点「设为当前」不受此限制（那是显式操作）。
 */
export function isEndfieldAccount(account: Account): boolean {
  return account.game !== "arknights";
}
