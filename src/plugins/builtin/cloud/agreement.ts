/**
 * 云端数据处理协议全文（中英双语）。
 *
 * 协议正文属于「法律内容文档」而非 UI 串：随语言整体取用，不进 locales/translation.json。
 * `CLOUD_AGREEMENT_VERSION` 必须与服务端 `DEFAULT_CONSENT_VERSION`
 * （endprotocol-cloud `src/db.ts`）保持一致；服务端升版本号后客户端会重新征求同意。
 */

export const CLOUD_AGREEMENT_VERSION = "2026-12-27";

export interface AgreementSection {
  heading: string;
  paragraphs?: string[];
  bullets?: string[];
}

export interface AgreementDocument {
  title: string;
  versionLabel: string;
  effectiveLabel: string;
  preamble: string;
  sections: AgreementSection[];
}

const zh: AgreementDocument = {
  title: "EndProtocol 云端数据处理协议",
  versionLabel: "版本",
  effectiveLabel: "生效日期",
  preamble:
    "本协议适用于 EndProtocol 桌面客户端（下称「本软件」）通过 EndProtocol 云服务器（下称「服务端」）提供的账号档案托管、云端签到与抽卡记录同步服务。您勾选同意并完成首次上传，即表示您已阅读、理解并同意本协议全部内容。除服务端发布新版本协议或您撤回同意外，本同意长期有效，不会反复要求您确认。",
  sections: [
    {
      heading: "一、收集的数据范围",
      bullets: [
        "账号凭据：调用森空岛（Skland）/ 鹰角网络接口所需的凭据（cred、token、hytoken）。",
        "账号与角色信息：账号昵称、头像地址，以及您选择托管的角色清单（角色 ID、服务器、游戏、昵称、等级、绑定 UID）。",
        "签到配置：各角色的云端签到开关与总开关。",
        "抽卡记录：您在客户端已同步的干员/武器卡池抽卡历史（卡池标识、抽卡序号、物品、星级、时间等字段）。",
      ],
    },
    {
      heading: "二、处理目的",
      bullets: [
        "托管账号与角色档案，实现跨设备一致查看。",
        "按既定时间在云端自动执行每日签到，并重试当天失败的角色。",
        "同步与合并抽卡记录，供统计分析与多设备共享。",
        "在角色列表中展示账号头像。",
      ],
    },
    {
      heading: "三、自动处理行为",
      bullets: [
        "服务端仅使用凭据调用官方接口完成签到与数据获取，不用于其他用途。",
        "定时任务过程中，服务端会自动刷新失效凭据并写回您的托管档案；客户端后续的自动上传会优先保留云端较新的凭据值，不会用本地旧值覆盖。",
        "角色云端签到开关（cloudSign）以服务端的设置为准；客户端自动上传时保持其现值不变。",
      ],
    },
    {
      heading: "四、存储与安全",
      bullets: [
        "档案数据保存在与您账号关联的对象存储（users/{userId}/profile.json），结构化索引保存在云端数据库；两者仅您本人和您所配置的服务端可访问。",
        "全链路使用 HTTPS 传输；登录会话使用带有效期的令牌，退出登录即失效。",
        "凭据不会发送给除服务端与官方接口之外的任何第三方。",
      ],
    },
    {
      heading: "五、第三方接口调用",
      bullets: [
        "为实现签到与数据获取，服务端会将凭据及必要的请求参数发送至森空岛 / 鹰角网络官方接口。除上述官方接口外，不存在其他第三方数据共享。",
      ],
    },
    {
      heading: "六、自动上传与同步的边界",
      bullets: [
        "首次上传成功后，在本地档案与云端不一致时，客户端会自动重新上传本地档案；其中凭据等动态字段按云端现值回填。您可在设置中随时关闭档案自动上传。",
        "抽卡记录同步开启后，客户端在后台自动比对并同步：一方明显更新时以新覆盖旧；双方各有独有记录或同序号内容冲突时不自动覆盖，将弹窗由您选择权威侧。您可在设置中随时关闭抽卡自动同步。",
      ],
    },
    {
      heading: "七、数据的保留、更正与删除",
      bullets: [
        "您可以随时在客户端查看本地/云端差异，用云端数据覆盖本地，或以本地上传覆盖云端。",
        "在客户端点击「删除云端数据并撤回同意」后，服务端将删除全部托管档案、签到记录、抽卡数据集与头像文件，并将您的同意标记为已撤回。",
        "删除云端账号将同步删除该账号下的全部数据。",
      ],
    },
    {
      heading: "八、您的权利",
      bullets: [
        "访问、更正、删除您的托管数据。",
        "随时撤回本协议项下的同意（撤回不影响撤回前处理活动的效力）。",
        "关闭任何一项云端功能，或切换到您自托管的服务端地址。",
      ],
    },
    {
      heading: "九、协议变更与再次同意",
      paragraphs: [
        "本协议版本号见标题下方。若服务调整需要变更协议，服务端将发布新的版本号；届时客户端会在上传前重新征求您的同意，旧版本同意下的上传将被服务端拒绝。版本号未变更时，您无需重复同意。",
      ],
    },
    {
      heading: "十、责任限制",
      paragraphs: [
        "云端签到与数据同步依赖官方接口的可用性与规则稳定。因官方接口变更、风控或不可抗力导致的签到失败、数据延迟，服务端将尽力恢复但不对结果作承诺。请妥善保管您的本机与账号安全；凭据在您退出登录或删除数据后立即失效。",
      ],
    },
  ],
};

const en: AgreementDocument = {
  title: "EndProtocol Cloud Data Processing Agreement",
  versionLabel: "Version",
  effectiveLabel: "Effective",
  preamble:
    "This agreement governs the profile hosting, cloud check-in and gacha-record sync services provided by the EndProtocol desktop client (the \"Client\") through the EndProtocol Cloud server (the \"Server\"). By granting consent and completing the first upload, you acknowledge that you have read, understood and agreed to the entire agreement. Unless the Server publishes a new version or you revoke consent, your consent remains valid and will never be requested again repeatedly.",
  sections: [
    {
      heading: "1. Data Collected",
      bullets: [
        "Account credentials required to call the Skland / Hypergryph APIs (cred, token, hytoken).",
        "Account and role information: nickname, avatar URL, and the roles you choose to host (role ID, server, game, nickname, level, bound UID).",
        "Check-in configuration: per-role and master cloud check-in switches.",
        "Gacha records: operator/weapon banner history synced in the Client (banner ID, sequence ID, item, rarity, timestamp, etc.).",
      ],
    },
    {
      heading: "2. Purposes of Processing",
      bullets: [
        "Host your account profile for a consistent cross-device experience.",
        "Run daily check-ins automatically on schedule and retry roles that failed the same day.",
        "Synchronise and merge gacha records for statistics and multi-device sharing.",
        "Display account avatars in the role list.",
      ],
    },
    {
      heading: "3. Automated Behaviour",
      bullets: [
        "The Server uses your credentials solely to call official APIs for check-ins and data retrieval, and for no other purpose.",
        "During scheduled runs the Server refreshes expired credentials and writes them back to your hosted profile; subsequent automatic Client uploads preserve the newer server-side credentials instead of overwriting them with stale local values.",
        "The per-role cloud check-in switch (cloudSign) is authoritative on the Server; automatic uploads keep its current value.",
      ],
    },
    {
      heading: "4. Storage and Security",
      bullets: [
        "Profiles are stored in object storage bound to your account (users/{userId}/profile.json) with structured indexes in the cloud database; only you and the Server you configure can access them.",
        "All traffic uses HTTPS; login sessions use expiring tokens and are invalidated on logout.",
        "Credentials are never sent to any third party other than the Server and the official APIs.",
      ],
    },
    {
      heading: "5. Third-Party API Calls",
      bullets: [
        "To perform check-ins and data retrieval, the Server sends your credentials and the required request parameters to the official Skland / Hypergryph APIs. No other third-party sharing exists.",
      ],
    },
    {
      heading: "6. Limits of Automatic Upload and Sync",
      bullets: [
        "After your first successful upload, the Client automatically re-uploads your local profile whenever it diverges from the cloud copy; dynamic credential fields are echoed back from the Server. You may disable automatic profile upload in settings at any time.",
        "With gacha sync enabled, the Client compares and syncs in the background: the clearly newer side overwrites the older one; when both sides hold unique records or same-sequence records conflict, nothing is overwritten and a dialog asks you to pick the authoritative side. You may disable automatic gacha sync at any time.",
      ],
    },
    {
      heading: "7. Retention, Correction and Deletion",
      bullets: [
        "You can review local/cloud differences at any time, overwrite local with cloud data, or re-upload local data.",
        'Choosing "Delete cloud data and revoke consent" in the Client wipes all hosted profiles, check-in records, gacha datasets and avatar files on the Server, and marks your consent as revoked.',
        "Deleting your cloud account removes all associated data.",
      ],
    },
    {
      heading: "8. Your Rights",
      bullets: [
        "Access, correct and delete your hosted data.",
        "Revoke consent under this agreement at any time (revocation does not affect the lawfulness of processing before revocation).",
        "Turn off any cloud feature, or point the Client at your self-hosted Server.",
      ],
    },
    {
      heading: "9. Changes and Re-consent",
      paragraphs: [
        "The version number is shown under the title. If the service changes in a way that requires amending this agreement, the Server publishes a new version; the Client will then ask for your consent again before uploading, and uploads under the previous version are rejected. As long as the version is unchanged, you will never be asked to consent again.",
      ],
    },
    {
      heading: "10. Limitation of Liability",
      paragraphs: [
        "Cloud check-ins and syncing depend on the availability and rules of the official APIs. The Server will strive to recover from failures caused by API changes, risk controls or force majeure, but makes no outcome guarantee. Keep your devices safe; credentials stop working immediately after you log out or delete your data.",
      ],
    },
  ],
};

export function getCloudAgreement(language: string): AgreementDocument {
  return language.toLowerCase().startsWith("zh") ? zh : en;
}
