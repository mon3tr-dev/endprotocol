use serde::{Deserialize, Serialize};

/// 游戏渠道。
///
/// 前四个是《明日方舟：终末地》的服务器分支，后两个是《明日方舟》的服务器分支。
/// 两者共用同一套启动器接口（`launcher.hypergryph.com/api/proxy/batch_proxy`）与同一套
/// 下载/更新协议（加密清单 + WinZip AES 分卷补丁），差异集中在 appcode、CDN 一级路径、
/// 可执行文件名与数据目录，所以在这里统一承载。
///
/// 明日方舟的 appcode 与终末地不同（`GzD1CpaWgmSq1wew`，官服/B 服同 appcode，
/// 靠 `channel`/`sub_channel` 区分），线上实测确认。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Hash)]
pub enum GameChannel {
    /// 终末地 · 国服官服
    #[serde(rename = "official")]
    Official,
    /// 终末地 · 国服 B 服
    #[serde(rename = "bilibili")]
    Bilibili,
    /// 终末地 · 国际服
    #[serde(rename = "global")]
    Global,
    /// 终末地 · 国际服 Google Play
    #[serde(rename = "google_play")]
    GooglePlay,
    /// 明日方舟 · 国服官服
    #[serde(rename = "arknights")]
    Arknights,
    /// 明日方舟 · 国服 B 服
    #[serde(rename = "arknights_bilibili")]
    ArknightsBilibili,
}

impl GameChannel {
    pub fn as_str(&self) -> &'static str {
        match self {
            GameChannel::Official => "official",
            GameChannel::Bilibili => "bilibili",
            GameChannel::Global => "global",
            GameChannel::GooglePlay => "google_play",
            GameChannel::Arknights => "arknights",
            GameChannel::ArknightsBilibili => "arknights_bilibili",
        }
    }

    /// 游戏标识：`endfield`（终末地）/ `arknights`（明日方舟）。
    ///
    /// 用于按游戏区分的东西：Steam 快捷方式图标缓存、运行时长统计、界面分组。
    pub fn game_id(&self) -> &'static str {
        match self {
            GameChannel::Arknights | GameChannel::ArknightsBilibili => "arknights",
            _ => "endfield",
        }
    }

    /// 是否为《明日方舟》
    pub fn is_arknights(&self) -> bool {
        matches!(
            self,
            GameChannel::Arknights | GameChannel::ArknightsBilibili
        )
    }

    /// 游戏数据目录名（安装完整性检测用）
    pub fn data_dir_name(&self) -> &'static str {
        match self {
            GameChannel::Arknights | GameChannel::ArknightsBilibili => "Arknights_Data",
            _ => "Endfield_Data",
        }
    }

    /// 返回 API URL
    pub fn api_url(&self) -> &'static str {
        match self {
            GameChannel::Global | GameChannel::GooglePlay => {
                "https://launcher.gryphline.com/api/proxy/batch_proxy"
            }
            _ => "https://launcher.hypergryph.com/api/proxy/batch_proxy",
        }
    }

    /// 返回 Web API URL (用于公告/背景图)
    pub fn web_api_url(&self) -> &'static str {
        match self {
            GameChannel::Global | GameChannel::GooglePlay => {
                "https://launcher.gryphline.com/api/proxy/web/batch_proxy"
            }
            _ => "https://launcher.hypergryph.com/api/proxy/web/batch_proxy",
        }
    }

    /// 返回 appcode（游戏本体）
    pub fn app_code(&self) -> &'static str {
        match self {
            GameChannel::Official | GameChannel::Bilibili => "6LL0KJuqHBVz33WK",
            GameChannel::Global | GameChannel::GooglePlay => "YDUTE5gscDZ229CW",
            GameChannel::Arknights | GameChannel::ArknightsBilibili => "GzD1CpaWgmSq1wew",
        }
    }

    /// 返回 launcher_appcode（启动器本体，两个游戏共用官方启动器 appcode）
    pub fn launcher_app_code(&self) -> &'static str {
        match self {
            GameChannel::Global | GameChannel::GooglePlay => "YDUTE5gscDZ229CW",
            _ => "abYeZZ16BPluCFyT",
        }
    }

    /// 返回 channel
    pub fn channel(&self) -> &'static str {
        match self {
            GameChannel::Official | GameChannel::Arknights => "1",
            GameChannel::Bilibili | GameChannel::ArknightsBilibili => "2",
            GameChannel::Global | GameChannel::GooglePlay => "6",
        }
    }

    /// 返回 sub_channel
    pub fn sub_channel(&self) -> &'static str {
        match self {
            GameChannel::Official | GameChannel::Arknights => "1",
            GameChannel::Bilibili | GameChannel::ArknightsBilibili => "2",
            GameChannel::Global => "6",
            GameChannel::GooglePlay => "802",
        }
    }

    /// 返回 seq
    pub fn seq(&self) -> &'static str {
        match self {
            GameChannel::Global | GameChannel::GooglePlay => "3",
            _ => "5",
        }
    }

    /// 游戏可执行文件名
    pub fn executable_name(&self) -> &'static str {
        match self {
            GameChannel::Arknights | GameChannel::ArknightsBilibili => "Arknights.exe",
            _ => "Endfield.exe",
        }
    }

    /// 进程名（用于 utils/process.rs 的进程快照匹配与终止）
    pub fn process_name(&self) -> &'static str {
        self.executable_name()
    }

    /// **已知的 GameUUID**（官方启动器 `launcher_tmp\<GameUUID>\` 用的那个标识）。
    ///
    /// 逆向依据（Games.exe `sub_00151840` @`0x00151840`，2961 B）：官方从游戏清单解析出
    /// `uuid` 字段写入启动器配置 `all_game_uuid`，再与 `game_install_path` 一起持久化在
    /// `1.6.0\eld_Games.db`（加密）中。日志 `csc PrintConfig` 明文可见：
    /// `strProjectName: endfield, strAppCode: 6LL0KJuqHBVz33WK, strGameUUID: 24dab91f…`
    ///
    /// 关键事实：GameUUID **与安装目录无关**，只由「appcode + channel + sub_channel + region」
    /// 决定，因此本机实测拿到的值可直接当常量用。未收录的渠道返回 `None`，
    /// 由调用方回退到「目录探测 / 日志探测 / 确定性派生」。
    pub fn known_game_uuid(&self) -> Option<&'static str> {
        match self {
            // 终末地 · 国服官服（本机 E:\Endfield Game 实测）
            GameChannel::Official => Some("24dab91fe61d1e55938b25b74963cbc5"),
            // 明日方舟 · 国服官服（注册表 games 目录 + 日志实测 b77c220c…）
            GameChannel::Arknights => Some("b77c220c33d1428bb253d87d88440297"),
            // 明日方舟 · 国服 B 服（本机 E:\Arknights Game Bilibili 实测）
            GameChannel::ArknightsBilibili => Some("e8b95869e858ff877da4d2b6280302ce"),
            // PopuCom 的值仅用于对照，本项目不支持该游戏
            // 9882a5f6a48bb3b2d0cd4610b7167114
            // 终末地 B 服 / 国际服 / GooglePlay 与明日方舟海外：未实测，交给运行时探测
            GameChannel::Bilibili | GameChannel::Global | GameChannel::GooglePlay => None,
        }
    }

    /// 该渠道是否支持"渠道切换"（换服）。
    ///
    /// 两个游戏的渠道差异都完整落在各自的 `game_files` 清单里（实测 2026-11-08）：
    /// - 终末地：官/B/国际/GooglePlay 四渠道清单互 diff 换差异文件；
    /// - 明日方舟：官服与 B 服（同 appcode，channel 1/2）清单 diff 约
    ///   706 MB 下载（B 服独有 `BLPlatform64/` 186 MB、官服独有 `hgsdk.dll` 等
    ///   1.9 MB、MD5 不同 520 MB），切换后 `config.ini` 的 channel 随包更新，
    ///   渠道识别自动跟随。
    pub fn supports_channel_switch(&self) -> bool {
        true
    }

    /// 公告 / Banner / 右侧栏的**回落渠道**：本渠道拿不到内容时改用哪个渠道的数据。
    ///
    /// 线上实测（`web/batch_proxy`，2026-11-08）：
    /// - B 服（终末地 `bilibili`、明日方舟 `arknights_bilibili`）的 `get_banner` /
    ///   `get_announcement` / `get_sidebar` 三项**全部返回空**，官服则分别有
    ///   9/20/9（终末地）与 8/9/7（明日方舟）条 → B 服回落同游戏的官服；
    /// - 明日方舟的海外参数（appcode 仍是 `GzD1CpaWgmSq1wew`）公告与右侧栏全空
    ///   → 回落终末地国际服并不合适，这里一律回落明日方舟官服；
    /// - 终末地 GooglePlay（sub_channel 802）公告与右侧栏与 Global 相同，背景图不同 →
    ///   回落 Global。
    ///
    /// 返回 `None` 表示本渠道就是该游戏的主渠道，不需要回落。
    pub fn notice_fallback_channel(&self) -> Option<GameChannel> {
        match self {
            // B 服 → 同游戏官服
            GameChannel::Bilibili => Some(GameChannel::Official),
            GameChannel::ArknightsBilibili => Some(GameChannel::Arknights),
            // Google Play 与 Global 同属国际服，公告/侧边栏同源
            GameChannel::GooglePlay => Some(GameChannel::Global),
            // 官服 / Global / 明日方舟官服：本身就是主渠道
            GameChannel::Official | GameChannel::Global | GameChannel::Arknights => None,
        }
    }
}

/// 活跃操作（统一管理安装/校验/切服状态）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum ActiveOperation {
    #[serde(rename = "installing")]
    Installing(OperationProgress),
    #[serde(rename = "verifying")]
    Verifying(OperationProgress),
    #[serde(rename = "repairing")]
    Repairing(OperationProgress),
    #[serde(rename = "switching")]
    Switching(SwitchProgress),
}

/// 通用操作进度（安装/校验/修复共用）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OperationProgress {
    pub stage: String,
    pub downloaded: u64,
    pub total: u64,
    pub current_file: Option<String>,
    pub file_index: usize,
    pub file_count: usize,
    #[serde(default)]
    pub verified_bytes: u64,
}

/// 切服进度（含阶段和渠道信息）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SwitchProgress {
    pub phase: String,
    pub downloaded: u64,
    pub total: u64,
    pub current_file: Option<String>,
    pub file_index: usize,
    pub file_count: usize,
    pub from_channel: String,
    pub to_channel: String,
}

/// 游戏安装状态
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GameStatus {
    pub is_installed: bool,
    pub has_update: bool,
    pub local_version: Option<String>,
    pub remote_version: Option<String>,
    pub has_preload: bool,
    pub preload_version: Option<String>,
    #[serde(default)]
    pub preload_installable: bool,
    /// 预下载分卷需下载的总字节数（`has_preload` 为 false 时为 0）
    #[serde(default)]
    pub preload_total_bytes: u64,
    pub preload_completed: bool,
    #[serde(default)]
    pub active_operation: Option<ActiveOperation>,
}

/// API 响应结构
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BatchProxyResponse {
    pub proxy_rsps: Vec<ProxyResponse>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProxyResponse {
    pub kind: String,
    #[serde(
        rename = "get_latest_game_rsp",
        skip_serializing_if = "Option::is_none"
    )]
    pub get_latest_game_rsp: Option<GetLatestGameRsp>,
    #[serde(rename = "get_banner_rsp", skip_serializing_if = "Option::is_none")]
    pub get_banner_rsp: Option<BannerRsp>,
    #[serde(
        rename = "get_announcement_rsp",
        skip_serializing_if = "Option::is_none"
    )]
    pub get_announcement_rsp: Option<AnnouncementRsp>,
    #[serde(
        rename = "get_main_bg_image_rsp",
        skip_serializing_if = "Option::is_none"
    )]
    pub get_main_bg_image_rsp: Option<MainBgImageRsp>,
    #[serde(rename = "get_sidebar_rsp", skip_serializing_if = "Option::is_none")]
    pub get_sidebar_rsp: Option<SidebarRsp>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GetLatestGameRsp {
    /// 0 = 无需更新，1 = 有新版本（整包）
    #[serde(default)]
    pub action: i32,
    pub version: String,
    /// 服务端视角的客户端版本（与 `version` 同时下发）
    #[serde(default)]
    pub client_version: String,
    /// 启动器维度的动作（是否需要先更新启动器）
    #[serde(default)]
    pub launcher_action: i32,
    #[serde(default)]
    pub pkg: Option<PkgInfo>,
    /// 版本差量/整文件补丁包（`patch`）。
    ///
    /// 官方逆序结论（本机 Games.exe `ParseLatestGameJson` 字段解析顺序 + 线上响应实测）：
    /// `cd_key` / `v2_*` / `patches` 都属于 **`patch` 对象**，`pkg` 里没有 `cd_key`。
    /// 只有请求里带上本地版本、且服务端能给出相邻版本补丁时才有值。
    #[serde(default)]
    pub patch: Option<PatchInfo>,
    /// 预下载补丁包（`pre_patch`）。
    ///
    /// 官方只在正式发版前提供，且仅当请求里带上本地版本号时才会返回；
    /// 请求不带版本（如全新安装）时该字段为 null。
    /// 注意：`pre_patch` **不含 `cd_key`**——密钥要等正式发版、`patch` 下发后才有。
    #[serde(default)]
    pub pre_patch: Option<PrePatch>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PkgInfo {
    pub file_path: String,
    /// 历史形态兼容位。实测 `pkg` 响应里没有该键，官方真值在 `PatchInfo::cd_key`。
    #[serde(default, skip_serializing)]
    pub cd_key: Option<String>,
}

/// 版本补丁包（`get_latest_game_rsp.patch`）。
///
/// 官方客户端与 Games.exe 的实际用法（本机复现确认）：
/// - `patches[]` 是 **WinZip AES（AE-2 / AES-256）加密的分卷 zip**，密码就是 `cd_key`（32 字符）；
/// - `url` 是同一批内容的 **未加密整包 zip**（官方作为回退形态）；
/// - 包内除游戏文件外还带 `game_files`（新版加密清单）、`package_files`（包内容 MD5 清单）、
///   `delete_files.txt`（需要删除的相对路径清单）三个控制文件。
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct PatchInfo {
    /// 补丁包解密密钥：既是 WinZip AES 分卷的 zip 密码，也是 `verify_files` 的密钥来源。
    #[serde(default)]
    pub cd_key: String,
    /// 未加密的整补丁 zip（回退用，可直取）
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub md5: String,
    #[serde(default)]
    pub package_size: String,
    #[serde(default)]
    pub total_size: String,
    #[serde(default)]
    pub file_id: String,
    /// 加密分卷列表（`.zip.001`、`.zip.002` … 顺序拼接为一个 ZIP）
    #[serde(default)]
    pub patches: Vec<PatchPart>,
    #[serde(default)]
    pub v2_patch_info_url: String,
    #[serde(default)]
    pub v2_patch_info_md5: String,
    #[serde(default)]
    pub v2_patch_info_size: String,
    #[serde(default)]
    pub v2_verify_files_url: String,
    #[serde(default)]
    pub v2_verify_files_md5: String,
    #[serde(default)]
    pub v2_verify_files_size: String,
    #[serde(default)]
    pub v2_verify_category_list: Vec<String>,
}

impl PatchInfo {
    /// `cd_key` 规范化为可直接使用的密钥（去空白，空串视为不可用）
    pub fn normalized_cd_key(&self) -> Option<String> {
        let key = self.cd_key.trim();
        if key.is_empty() {
            None
        } else {
            Some(key.to_string())
        }
    }

    /// 分卷下载字节数之和；没有分卷时退回 `package_size`
    pub fn total_bytes(&self) -> u64 {
        let sum: u64 = self.patches.iter().map(|p| p.size()).sum();
        if sum > 0 {
            sum
        } else {
            self.package_size.parse().unwrap_or(0)
        }
    }

    /// 是否为**差量**补丁包（V2 补丁索引 `patch.json` 非空即判为差量）。
    ///
    /// 线上实测：终末地 1.6.3→1.6.4 是"整文件包"，`v2_patch_info_url` 为空，
    /// 包内条目就是最终文件，解压即可用；明日方舟 78.0.0→79.0.0 是差量包，
    /// `v2_patch_info_url` 指向 `patch.json`，包内是
    /// `vfs_files/vfs_patch/diff_<old>_<new>/xxx.ab_patch`，必须由 Patch.exe（hpatch）
    /// 结合本地 base 文件才能生成新文件。本实现不含 hpatch，所以提前绕过这条路径。
    pub fn is_delta(&self) -> bool {
        !self.v2_patch_info_url.trim().is_empty()
    }
}

/// 预下载补丁包（`get_latest_game_rsp.pre_patch`）
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct PrePatch {
    /// 预下载目标版本（尚未正式发布的新版本）
    #[serde(default)]
    pub version: String,
    /// 官方客户端填写的版本，实测与 `version` 相同
    #[serde(default)]
    pub client_version: String,
    /// 分卷下载总字节数（字符串形式的数字，等于各分卷 `package_size` 之和）
    #[serde(default)]
    pub package_size: String,
    /// 解压后总字节数（字符串形式的数字）
    #[serde(default)]
    pub total_size: String,
    /// 分卷列表（`.zip.001`、`.zip.002` … 顺序拼接为一个 ZIP）
    #[serde(default)]
    pub patches: Vec<PatchPart>,
}

impl PrePatch {
    /// 各分卷下载字节数之和
    pub fn total_bytes(&self) -> u64 {
        self.patches.iter().map(|p| p.size()).sum()
    }
}

/// 预下载分卷条目
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct PatchPart {
    /// CDN 地址（带 `auth_key` 查询串，过期后需重新请求 API）
    #[serde(default)]
    pub url: String,
    /// 分卷文件 MD5
    #[serde(default)]
    pub md5: String,
    /// 分卷字节数（字符串形式的数字）
    #[serde(default)]
    pub package_size: String,
}

impl PatchPart {
    /// 解析 `package_size`，解析失败按 0 处理
    pub fn size(&self) -> u64 {
        self.package_size.parse().unwrap_or(0)
    }
}

/// 清单文件条目（解密后的 NDJSON 格式）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ManifestFile {
    pub path: String,
    pub md5: String,
    pub size: i64,
}

// ===== V2 差量补丁索引（`patch.v2_patch_info_url` 指明的 `patch.json`）=====
//
// 官方在正式更新时下发这份明文索引（终末地 1.6.4→1.7.2 实测 322,746 B / 1235 条），
// 与加密分卷包配合使用：分卷包里的 `vfs_files/vfs_patch/diff_<new>_<old>/xxx_patch`
// 是 hpatch 补丁，必须结合本地旧文件才能生成新文件。
//
// 三种条目形态（实测分布）：
// - `patch[]` 非空：本地有可用的 base，只需下载/解压补丁，由 hpatch 生成目标文件；
// - `local_path` 非空：目标文件在包的 `vfs_files/files/...` 下原样提供，直接解压铺盘；
// - 两者皆空：目标文件就是包内同名条目（或已在本地，无需变更）。

/// V2 补丁索引根对象。
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct V2PatchIndex {
    /// 目标版本号（如 `1.7.2`）
    #[serde(default)]
    pub version: String,
    /// 差量条目的公共前缀（终末地实测为空串）
    #[serde(default)]
    pub vfs_base_path: String,
    #[serde(default)]
    pub files: Vec<V2PatchEntry>,
    #[serde(default)]
    pub schema_version: i64,
}

/// 索引中的一个目标文件。
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct V2PatchEntry {
    /// 目标文件相对安装根目录的路径
    #[serde(default)]
    pub name: String,
    /// 可达的中间路径；本实现不依赖它
    #[serde(default)]
    pub name_path: String,
    /// 目标文件的 MD5
    #[serde(default)]
    pub md5: String,
    /// 目标文件长度
    #[serde(default)]
    pub size: i64,
    /// 1 = 常规条目，2 = 整文件覆盖条目（实测 1217 / 18）
    #[serde(default, rename = "diffType", alias = "diff_type")]
    pub diff_type: i64,
    /// 可用的 hpatch 补丁链（通常 1 段）
    #[serde(default)]
    pub patch: Vec<V2PatchPart>,
    /// 整文件在包内的路径（形如 `vfs_files/files/<name>`）
    #[serde(default)]
    pub local_path: String,
}

/// 一段 hpatch 补丁：用 `base_file` + `patch` 生成目标文件。
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct V2PatchPart {
    /// base（本地旧文件）相对安装根目录的路径
    #[serde(default)]
    pub base_file: String,
    #[serde(default)]
    pub base_file_path: String,
    /// base 的 MD5（用于确认本地文件确实是这版旧文件）
    #[serde(default)]
    pub base_md5: String,
    /// base 的长度
    #[serde(default)]
    pub base_size: i64,
    /// 补丁在包内的相对路径（`diff_<new>_<old>/xxx_patch`）
    #[serde(default)]
    pub patch: String,
    #[serde(default)]
    pub patch_path: String,
    /// 补丁本身的长度
    #[serde(default)]
    pub patch_size: i64,
}

/// 游戏包信息（含版本和资源地址）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemotePackage {
    pub version: String,
    pub resource_base_url: String,
    pub has_preload: bool,
    pub preload_version: Option<String>,
    /// 预下载分卷列表（顺序即拼接顺序）
    pub preload_parts: Vec<PatchPart>,
    /// 预下载分卷下载字节数之和
    pub preload_total_bytes: u64,
    /// 预下载包解压后的总字节数
    pub preload_expanded_bytes: u64,
    /// 服务端是否下发了版本补丁包（`patch`）
    #[serde(default)]
    pub has_patch: bool,
    /// 补丁分卷列表（加密，顺序即拼接顺序）
    #[serde(default)]
    pub patch_parts: Vec<PatchPart>,
    /// 补丁分卷下载字节数之和
    #[serde(default)]
    pub patch_total_bytes: u64,
    /// 是否有未加密的整补丁包（`patch.url`）
    #[serde(default)]
    pub has_patch_whole: bool,
    /// 补丁包是否为**差量**形态（V2 索引非空；差量包需要 hpatch，本实现会绕过它）
    #[serde(default)]
    pub patch_is_delta: bool,
    /// 未加密整补丁包（`patch.url`）——差量包走不通时可直接下载它铺盘
    #[serde(default)]
    pub patch_whole_url: String,
    /// 未加密整补丁包的 MD5（`patch.md5`，可能为空）。实测这就是 `patch.url` 那份 zip 的
    /// MD5（终末地 1.6.3→1.6.4 的 `patch.url` 3,073,906 B 实测 md5 = `patch.md5`）。
    #[serde(default)]
    pub patch_whole_md5: String,
    /// `patch.package_size`（分卷合计字节数），**不是**整补丁 zip 的实际长度：
    /// 明日方舟 79.0.0 该值为 1,221,839,400，而 `patch.url` 实际 3,518,344,483 B。
    /// 只用于日志与粗略预估，进度以响应 `Content-Length` 为准。
    #[serde(default)]
    pub patch_whole_bytes: u64,
    /// V2 补丁索引（`patch.v2_patch_info_url`，明文 `patch.json`）。
    ///
    /// 非空即表示这是**差量更新**：分卷包里是 hpatch 补丁，需要结合本地旧文件生成新文件。
    /// 空串表示服务端没有提供差量索引。
    #[serde(default)]
    pub v2_patch_index_url: String,
    /// V2 补丁索引的 MD5（`patch.v2_patch_info_md5`），用于校验索引完整性。
    #[serde(default)]
    pub v2_patch_index_md5: String,
}

/// 下载进度
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DownloadProgress {
    pub downloaded: u64,
    pub total: u64,
    pub stage: String,
    pub current_file: Option<String>,
    pub file_index: usize,
    pub file_count: usize,
    #[serde(default)]
    pub verified_bytes: u64,
}

impl Default for DownloadProgress {
    fn default() -> Self {
        Self {
            downloaded: 0,
            total: 0,
            stage: String::new(),
            current_file: None,
            file_index: 0,
            file_count: 0,
            verified_bytes: 0,
        }
    }
}

/// 安装/更新阶段
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub enum InstallStage {
    #[serde(rename = "checking")]
    Checking,
    #[serde(rename = "comparing")]
    Comparing,
    #[serde(rename = "downloading")]
    Downloading,
    #[serde(rename = "verifying")]
    Verifying,
    /// 校验本地已有的**预下载分卷**（命中本地缓存、不触网）。
    ///
    /// 与 `Verifying` 区分开：`Verifying` 是「校验游戏文件/补丁条目」，这里专指
    /// 「本地已经有预下载产物，正在逐卷核对 MD5 并搬到暂存区」。前端据此显示
    /// 「正在校验本地文件」而不是「下载中」——否则明明不下载却报下载，用户会以为
    /// 在走全量下载而反复取消。
    #[serde(rename = "verifying_local")]
    VerifyingLocal,
    #[serde(rename = "repairing")]
    Repairing,
    /// 预下载（官方预发布补丁分卷下载）
    #[serde(rename = "preloading")]
    Preloading,
    #[serde(rename = "applying")]
    Applying,
    #[serde(rename = "completed")]
    Completed,
    #[serde(rename = "error")]
    Error,
}

impl InstallStage {
    pub fn as_str(&self) -> &'static str {
        match self {
            InstallStage::Checking => "checking",
            InstallStage::Comparing => "comparing",
            InstallStage::Downloading => "downloading",
            InstallStage::Verifying => "verifying",
            InstallStage::VerifyingLocal => "verifying_local",
            InstallStage::Repairing => "repairing",
            InstallStage::Preloading => "preloading",
            InstallStage::Applying => "applying",
            InstallStage::Completed => "completed",
            InstallStage::Error => "error",
        }
    }
}

/// 清单比较结果：需要下载的文件
#[derive(Debug, Clone)]
pub struct FilePlan {
    pub manifest: ManifestFile,
    pub source_path: Option<String>, // 本地已有的匹配文件路径
}

/// 持久化的 payload 状态
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PayloadState {
    pub channel: String,
    pub version: String,
    pub manifest_sha256: String,
    pub file_count: usize,
    pub total_bytes: u64,
    pub updated_at: String,
    #[serde(default)]
    pub preload_version: Option<String>,
    #[serde(default)]
    pub preload_completed: bool,
}

/// 安装/更新操作结果
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LauncherResult {
    pub success: bool,
    pub message: String,
    pub version: Option<String>,
    /// 非致命提示（`<token>: <detail>`，见 utils/official_launcher.rs）。
    /// 目前只有「未找到签名有效的官方启动器，已回退到直接启动」会用到。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
}

// ========== Banner / Announcement / Background ==========

/// Banner 条目
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BannerItem {
    pub image_url: String,
    pub jump_url: String,
}

/// 公告条目
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AnnouncementItem {
    pub category: String,
    pub title: String,
    pub date: String,
    pub jump_url: String,
}

/// 公告内容（含 Banner + 公告 + 侧边栏链接）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LauncherNoticeContent {
    pub banners: Vec<BannerItem>,
    pub announcements: Vec<AnnouncementItem>,
    pub sidebars: Vec<SidebarItem>,
}

/// 游戏内公告（`game-hub.hypergryph.com/bulletin`）列表项
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GameBulletinItem {
    /// 公告 ID（字符串，可能带前导零，如 `"0671"`）
    pub cid: String,
    /// 官方分类：`events` / `updates` / `news`
    pub tab: String,
    /// 0 = 普通列表公告，1 = 声明/指引类置顶公告
    pub bulletin_type: i64,
    /// `rich_text`（富文本）或 `picture`（单图）
    pub display_type: String,
    pub title: String,
    pub start_at: i64,
    pub focus: bool,
}

/// 游戏内公告详情（`html` 已由后端 ammonia 白名单清洗）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GameBulletinDetail {
    pub cid: String,
    pub tab: String,
    pub display_type: String,
    pub title: String,
    pub header: String,
    pub start_at: i64,
    /// 清洗后的正文 HTML（`display_type == "rich_text"`）
    pub html: String,
    /// 大图地址（`display_type == "picture"`）
    pub image_url: String,
    /// 大图或跳转按钮关联的落地链接（仅 http/https，可能为空）
    pub jump_url: String,
}

/// 启动器侧边栏（官方社媒 / 工具）条目。
///
/// 对应 `get_sidebar_rsp.sidebars[]`。原始数据里链接可能放在条目自身
/// （`jump_url` / `pic`），也可能只放在 `sidebar_labels[0]`（如 `CS`），
/// 后端已把两处合并成单个扁平条目，前端不必再处理分组结构。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SidebarItem {
    /// 渠道标识，如 `Skland` / `Bilibili` / `Weibo` / `Taptap` / `Douyin` /
    /// `Xiaohongshu` / `Wechat` / `CS` / `SklandTool`，前端据此匹配本地图标。
    pub media: String,
    /// 展示类型原值：`DisplayType_LIST`（单条链接）或 `DisplayType_GRID`（一组工具链接）。
    pub display_type: String,
    /// 悬停提示与二维码说明文案（`pic.description`，缺失时取 `sidebar_labels[0].content`）。
    pub title: String,
    /// 二维码 / 配图地址（`pic.url`），为空表示没有可展示的图（如客服条目）。
    pub qr_url: String,
    /// 点击打开的网页地址，为空表示只能扫码（如微信公众号）。
    pub jump_url: String,
    /// 官方是否要求带登录态打开该链接（仅透传，当前前端未使用）。
    pub need_token: bool,
}

/// Banner API 响应
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BannerRsp {
    #[serde(default)]
    pub banners: Vec<BannerRspItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BannerRspItem {
    pub url: String,
    pub jump_url: String,
}

/// 公告 API 响应
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AnnouncementRsp {
    #[serde(default, alias = "tab_list")]
    pub tabs: Vec<AnnouncementTab>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AnnouncementTab {
    #[serde(alias = "tab_name", alias = "tabName", default)]
    pub tab_name: String,
    #[serde(default)]
    pub announcements: Vec<AnnouncementApiItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AnnouncementApiItem {
    #[serde(default)]
    pub content: String,
    #[serde(default, alias = "title")]
    pub title: Option<String>,
    #[serde(default, alias = "startTs", alias = "start_ts")]
    pub start_ts: Option<String>,
    #[serde(default, alias = "jumpUrl", alias = "jump_url")]
    pub jump_url: Option<String>,
}

/// 侧边栏 API 响应
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SidebarRsp {
    #[serde(default)]
    pub sidebars: Vec<SidebarApiItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SidebarApiItem {
    #[serde(default)]
    pub media: String,
    #[serde(default)]
    pub display_type: String,
    #[serde(default)]
    pub pic: Option<SidebarPic>,
    #[serde(default)]
    pub sidebar_labels: Vec<SidebarLabel>,
    #[serde(default)]
    pub jump_url: String,
    #[serde(default)]
    pub need_token: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SidebarPic {
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub description: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SidebarLabel {
    #[serde(default)]
    pub content: String,
    #[serde(default)]
    pub jump_url: String,
    #[serde(default)]
    pub pic_url: String,
    #[serde(default)]
    pub need_token: bool,
}

/// 背景图 API 响应
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MainBgImageRsp {
    #[serde(rename = "main_bg_image", default)]
    pub main_bg_image: Option<MainBgImageData>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MainBgImageData {
    pub url: String,
    #[serde(default)]
    pub video_url: Option<String>,
}

/// 启动器背景媒体（图片与视频地址一起返回，由前端按设置选择）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackgroundMedia {
    #[serde(default)]
    pub image_url: Option<String>,
    #[serde(default)]
    pub video_url: Option<String>,
}

/// 安装目录扫描结果
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileScanResult {
    /// 渠道是否已识别
    pub channel_detected: bool,
    /// 识别到的渠道
    pub detected_channel: Option<String>,
    /// 清单中的总文件数
    pub total_files: usize,
    /// 已存在且完整的文件数
    pub valid_files: usize,
    /// 已存在但损坏的文件数
    pub corrupted_files: usize,
    /// 不存在的文件数
    pub missing_files: usize,
    /// 已存在文件的总字节数
    pub existing_bytes: u64,
    /// 需要下载的总字节数
    pub download_bytes: u64,
    /// 损坏的文件路径列表（最多20条）
    pub corrupted_file_list: Vec<String>,
    /// 不存在的文件路径列表（最多20条）
    pub missing_file_list: Vec<String>,
}
