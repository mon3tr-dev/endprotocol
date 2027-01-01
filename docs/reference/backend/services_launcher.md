# GameLauncherService（启动器/下载/进程管理）— 功能参考

> 逐行精读源码生成。行号基于当前工作区版本，仅用于快速定位。
> 覆盖文件：`src-tauri/src/services/game_launcher_service.rs`（共 4990 行）。
> 「进程启动/检测/杀死」「磁盘空间」「渠道特征识别」**不在本文件**，位于 `src-tauri/src/commands/launcher.rs`，下文关键流程中单独标注其行号。

**文件职责**：游戏启动器后端核心服务，负责远程版本检查、文件清单下载解密、安装/更新（补丁包优先 + 并发下载 + 断点续传 + MD5 校验 + 暂存原子应用）、完整性校验与修复、预下载（preload）与补丁包应用、渠道切换（5 阶段带回滚）、Banner/公告/背景媒体获取，并维护全局下载/切换取消标志与「活跃操作」状态。**同一套链路同时服务《明日方舟：终末地》与《明日方舟》**——两个游戏的接口、清单加密方式与补丁协议相同，差异（appcode、CDN 路径、exe 名、数据目录名）全部收敛在 `GameChannel` 里。

**状态注册方式**：`lib.rs:379` 创建 `Arc<GameLauncherService>` 并 `app.manage(...)` 注入 Tauri State；command（`commands/launcher.rs`）以 `tauri::State<'_, Arc<GameLauncherService>>` 直接取用。服务**不再被一把外层锁包住**：内部可变状态只有 `active_operation: Arc<Mutex<Option<ActiveOperation>>>`，全部方法都只需 `&self`，所以读写命令可以并发。历史上这里用 `Arc<tokio::sync::Mutex<GameLauncherService>>` 并把锁握满整段操作，于是一次几十分钟的下载会把公告、背景图、状态查询全部堵在锁上——前端刷新后启动流程的任务里正好有公告和背景图，于是卡死在「正在加载初始数据…」。需要互斥的只剩「会写安装目录」的长任务：`launcher_install_or_update` / `launcher_verify_and_repair` / `launcher_preload_download` / `launcher_install_preload` / `launcher_switch_channel` 先经 `commands/launcher.rs` 的 `acquire_write_gate(svc)` 取得 `write_gate`（容量 1 的 `Semaphore`）permit，permit 随函数结束自动释放；取消类接口（`cancel_download` 等）是模块级自由函数，command 直接调用，不取锁。写安装目录的任务另在安装目录根下独占持有 `.endprotocol.lock`（`utils/dir_lock.rs`，`DirLock` drop 释放）——**只锁这个专用文件，不锁 exe/DLL**：任务自己也要覆盖/删除它们，把游戏文件当锁会让 Phase 3/4 的 `copy`/`rename` 拿到 os error 32。

**主要依赖**：`reqwest::Client`（API 超时 30s、下载客户端连接 30s/读 120s，UA `EndProtocol/0.1.0`）；`futures_util::StreamExt`（字节流）；`tokio::sync::{Mutex, Semaphore}` + `tokio::task::JoinSet`（并发下载/校验）；`walkdir::WalkDir`（目录遍历）；`zip::ZipArchive` + 自定义 `MultipartZipReader`（多分卷 ZIP 解密解压）；`tauri::Emitter`（事件 emit）；`crate::models::game::*`（全部数据结构，定义在 `models/game.rs`）；`crate::utils::capture`（`send`/`send_stream`，网络录制包装）；`crate::utils::hg_crypto`（AES-256-CBC 解密、MD5/SHA-256）；`crate::utils::paths::app_data_dir()`；`uuid::Uuid`、`chrono`、`serde_json`、`tracing`。

## 逆向对齐说明（与官方 Hypergryph Launcher 一致的实现依据）

以下结论来自对官方 `Games.exe` / `hgdownloadsdk.dll` / `Patch.exe` 的静态逆向与本机实测，代码按此实现：

| 官方行为 | 逆向坐标 / 证据 | 本服务的对应实现 |
| --- | --- | --- |
| `cd_key` 属于 **`patch`** 对象（不在 `pkg` 里） | `Games.exe!CLibNetworkUtils::ParseLatestGameJson` @ `0x002f1e80`；线上 `get_latest_game` 响应实测 | `PatchInfo::cd_key`（`pkg.cd_key` 仅作兜底） |
| 补丁分卷是 **WinZip AES（AE-2/AES-256）加密 ZIP**，密码 = `cd_key` | 本机 `7zg.exe` + `cd_key` 解出包内全部文件且 MD5 与清单一致；错误密码失败；zip crate 复核一致 | `zip::ZipArchive::by_index_decrypt(..., cd_key.as_bytes())` |
| 官方用 `7zg.exe x -y -o"…" "<分卷>" [-p"<cd_key>"] -qtw<w> -qtfw<w>` 解压 | `Games.exe!CDecompressAssist::Start` @ `0x002b47e0`（`-p"%1"` @ `0x002b4a2f`、模板 @ `0x002b4af0`）；日志 `qep StartProcess … 7zg.exe` + `LogUnzipFinishEvent type:update_unzip` | `extract_encrypted_archive`（等价解密解压） |
| 包内 `package_files` / `delete_files.txt` / `patch.json` 是控制文件，**不落盘**；`game_files` 是正式文件 | `Games.exe!CCopyGameFile` 跳过名单 @ `0x00278dc0`、`delete_files.txt` 路径构造 @ `0x00277c50`；实测官方安装目录只有 `game_files` | `ARCHIVE_CONTROL_FILES` + `apply_extracted_files` 过滤；`game_files` 照常应用 |
| 官方按 `delete_files.txt` 删除旧文件 | 同上（拼出 `<目录>\delete_files.txt`） | `remove_deleted_files` + `parse_delete_list` |
| `package_files` 是**本包文件清单**（与 `game_files` 同格式） | 实测阿米娅安装目录那份 510,176 B / 3115 条，固定 AES 解密后为 `{"path","md5","size"}` NDJSON | `verify_archive_package_files`（只校验解压目录里存在的条目，坏包不铺） |
| 预下载产物在正式更新时被直接消费（`bUsePreDownloadZip`） | 日志 `cga QueryAllBrokenState … bUsePreDownloadZip:{}` / `ClearDownloadFilesIfNeed … bUsePreDownloadPath:{}` | `download_parts_to_staging` 按「同名 + MD5」从 `.staging.preload.*` 复用 |
| **官方把游戏中间产物放 `<InstallRoot>\launcher_tmp\<GameUUID>\{preload,decompress}`，且预下载分卷带 `.tmp` 后缀、只放 `preload`** | Games.exe `CGameVersion::GetPreDownloadPath_SubPath` 同族构造函数 @`0x0022ca40`（`\predownload`+`\launcher_tmp`）、`0x0022c530`（`\decompress`）；日志 `chdb enter Download ... strDownloadPath:.../predownload, strDecompressPath:.../preload`；全部日志中 `.zip.NNN.tmp` 只落在 `decompress`(182)/`preload`(69)，`download`/`predownload` 零命中；`cul CheckFile ... <preload>\<name>.zip.006.tmp` | 本服务写入 `<InstallRoot>\launcher_tmp\<GameUUID>\preload`（分卷先 `.tmp`、校验后转正）；读取时同时覆盖官方 `preload` 与旧 `.staging.preload.*`，并接受 `.tmp` 名 |
| 常规更新走补丁包（下载分卷 → 解压 → 覆盖）；官方历史日志里解压事件**全部**是 `update_unzip` | 日志 `LogUnzipFinishEvent … vecFiles=[j9HZmer9RNws8Oly_1_6_4_1_6_3.zip.001]`（= `patch.patches[0]`）；`type:` 取值统计 4/4 为 `update_unzip` | `install_or_update` 优先 `install_from_archive_parts` |
| 差量包（含 hpatch `_patch` 条目）必须由 Patch.exe 结合本地 base 打补丁 | `Patch.exe!CPatchCotroller::DoPatch` @ `0x000729f0`；`patch.json` 的 `patch[]` 数组语义；线上实测：终末地 1.6.3→1.6.4 的 `v2_patch_info_url` 为空（整文件包），明日方舟 78.0.0→79.0.0 非空（差量包） | 选路阶段用 `PatchInfo::is_delta`（`v2_patch_info_url` 非空）识别差量包；解压阶段仍兜底检测 `_patch` 条目并返回 `ERR_DELTA_ARCHIVE` |
| 差量包之外，服务端还提供 `patch.url`：**未加密的整补丁 zip，条目就是最终游戏文件** | 实测明日方舟 79.0.0 这份 3,518,344,483 B / 3616 条目 / **0 加密条目 / 0 `_patch` 条目**，抽样 `config.ini`、`WebviewConfig/WebPortalSign.gryph` 的 MD5 与清单一致 | `install_from_whole_patch_zip`（L2647）：差量包场景下先下载明文整包铺盘，失败才回退清单逐文件 |
| `total_size` 是"预留空间估计"，不是解压后大小 | 实测倍率 1.66×~2.5×（补丁/整包各自不同） | 进度分母用实际解压条目之和，`total_size` 仅兜底 |
| 两个游戏共用同一条下载/更新协议 | 明日方舟 appcode `GzD1CpaWgmSq1wew`（官服/B 服同 appcode，靠 channel 1/2 区分），清单同样是"固定 AES 加密 NDJSON"，`ak.hycdn.cn` 免签名直取（抽样实测 200 + Content-Length 与清单一致） | `GameChannel` 承担游戏维度：appcode / exe 名（`Arknights.exe`）/ 数据目录（`Arknights_Data`）都从渠道取；下载、补丁、预下载、修复链路完全复用 |

## 内部结构总览

| 区间 | 内容 |
| --- | --- |
| 1-17 | `use` 导入（std/fs/io/path/atomic、futures_util、reqwest、tauri、tokio、walkdir、zip、models、utils） |
| 19-46 | 模块级静态取消标志 `DOWNLOAD_CANCELLED`(L19)、`SWITCH_CANCELLED`(L20)、`CANCEL_CLEANUP_REQUESTED`(L22) 与暂存/归档常量（L25/27/29/31/42/44/46） |
| 49-101 | 归档辅助：`is_archive_control_file`(L49)、`parse_delete_list`(L63) |
| 103-122 | 5 个取消标志自由函数 |
| 125-210 起 | `cleanup_staging_files`、`dir_has_files`、`has_download_cache`（均已支持官方 `launcher_tmp\<GameUUID>\` 布局）；紧随其后是 GameUUID 解析与官方布局构造函数（`resolve_game_uuid` / `ensure_official_layout` / `official_preload_dir` / `official_decompress_dir` / `migrate_legacy_preload`） |
| 213-306 | `MultipartZipReader`：把多个 ZIP 分卷当作一个可随机访问的归档读取器 |
| 309-528 | `GameLauncherService` 初始化、版本检查（`get_latest_package` / `_with_cd_key`） |
| 530-740 | `check_status`、`scan_install_dir`、本地版本解析、版本比较 |
| 741-870 | 清单下载/解密/解析、路径安全校验 |
| 872-956 | `plan_updates`（更新计划：小文件按 MD5、大文件按大小） |
| 958-1120 | 下载原语：`download_file_with_resume`、`download_and_verify`（保留但无调用方） |
| 1122-1582 | `install_or_update`（补丁包优先 → 回退清单逐文件）与 `apply_staged_files` |
| 1584-2046 | 完整性校验与修复：`verify_and_repair` |
| L2112 | 预下载：`preload_download`（只下载分卷，不解压） |
| L2370 | `install_preload`（取密钥后进入归档应用） |
| L2484 | `install_from_archive_parts`：分卷 → 解密解压 → 自检 → 应用 → 落状态 |
| L2647 | `install_from_whole_patch_zip`：**差量包兜底**，下载明文整补丁 zip → 解压 → 自检 → 应用 → 落状态 |
| L2760 | `extract_plain_archive`：明文整补丁 zip 解压（仍拒绝 `_patch` 条目） |
| L2870 | `download_parts_to_staging`：分卷并发下载与跨暂存复用 |
| L3024 | `extract_encrypted_archive`：WinZip AES 分卷解密解压 + 差量形态检测 |
| L3152 | `apply_extracted_files`：控制文件过滤、原子替换 |
| L3257 | `remove_deleted_files`：按 `delete_files.txt` 删除旧文件 |
| L3303 | `read_archive_manifest`：优先使用包内 `game_files` |
| L3324 | `verify_archive_package_files`：包内清单自检 |
| L3376 | 分卷命名、预下载暂存目录的创建/定位/清理 |
| 3140-3233 | payload 状态与预下载状态的读写（`game_state/{channel}.json`） |
| 3235-3732 | Web 批量代理、Banner/公告/侧边栏/背景媒体 |
| 3734-4061 | 渠道切换 `switch_channel`（5 阶段 + 回滚） |
| 4063-4328 | 模块级 `subtract_download_progress`(L4063) 与 `download_single_file`(L4073) |
| — | 文件内**不**包含进程启动/检测/杀死、磁盘空间、渠道 DLL 识别（见 `commands/launcher.rs`） |

## 结构体与字段

### `GameLauncherService`（L309-313）

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| `http_client` | `reqwest::Client` | 通用 API 客户端，超时 30s，UA `EndProtocol/0.1.0` |
| `download_client` | `reqwest::Client` | 下载客户端：连接超时 30s、读超时 120s、不设总超时（支持大文件） |
| `active_operation` | `Arc<Mutex<Option<ActiveOperation>>>` | 当前活跃操作快照；仅 `switch_channel` 会写入/清空 |
| `write_gate` | `Arc<Semaphore>`（容量 1） | 只串行化「会写安装目录」的长任务：command 层 `acquire_write_gate` 取 permit 后再调用 `install_or_update` / `verify_and_repair` / `preload_download` / `install_preload` / `switch_channel`。**不再**用外层 `Mutex<GameLauncherService>` 把整个服务锁住——那会让下载堵死公告/背景图/状态查询 |

### 模块级静态与常量

| 符号 | 位置 | 含义 |
| --- | --- | --- |
| `DOWNLOAD_CANCELLED` | L19 | 全局下载/校验/归档应用取消标志 |
| `SWITCH_CANCELLED` | L20 | 切服取消标志，仅 `switch_channel` 各阶段检查 |
| `CANCEL_CLEANUP_REQUESTED` | L22 | 带路径取消时置位，服务在操作结束时据此删除续传暂存 |
| `INSTALL_STAGING_SUFFIX` | L25 | 清单安装暂存目录后缀 `.staging.resume` |
| `INSTALL_STAGING_VERSION_SUFFIX` | L27 | 暂存版本标记后缀 `.staging.resume.version` |
| `STAGED_REUSE_HASH_LIMIT` | L29 | 暂存小文件复用前重新校验 MD5 的尺寸上限（16 MB） |
| `PRELOAD_VERSION_MARKER` | L31 | 预下载目录内的目标版本标记文件名 `.preload_version` |
| `LAUNCHER_TMP_DIR` 等官方布局常量 | L33-61 | `launcher_tmp` + `preload`/`decompress`/`download`/`predownload`/`tmp` + 分卷下载中后缀 `.tmp` |
| `ARCHIVE_CONTROL_FILES` | L42 | 包内控制文件名单：`package_files` / `delete_files.txt` / `patch.json`（不落盘） |
| `ARCHIVE_DELETE_LIST` | L44 | 包内删除清单文件名 `delete_files.txt` |
| `ERR_DELTA_ARCHIVE` | L46 | 差量包错误前缀 `DELTA_ARCHIVE:`，调用方据此回退清单路径 |

### 关键 payload 结构（定义均在 `models/game.rs`，本文件只使用）

| 结构 | 关键字段 | 说明 |
| --- | --- | --- |
| `RemotePackage` (game.rs:358) | `version`、`resource_base_url`、`has_preload`、`preload_version`、`preload_parts`、`preload_total_bytes`、`preload_expanded_bytes`、`has_patch`、`patch_parts`、`patch_total_bytes`、`has_patch_whole` | 远程版本、资源基址、补丁分卷与预下载分卷；**不含解密密钥** |
| `PatchInfo` (game.rs:244) | `cd_key`、`url`、`patches`、`v2_*` | 版本补丁包；`cd_key` 是分卷 zip 密码（仅后端持有） |
| `PrePatch` / `PatchPart` (game.rs:302 / 329) | `PrePatch`：`version`、`client_version`、`package_size`、`total_size`、`patches`；`PatchPart`：`url`、`md5`、`package_size` | 预下载补丁包与分卷条目（`pre_patch` **无密钥**） |
| `ManifestFile` (game.rs:350) | `path`、`md5`(32 hex)、`size` | 解密后 NDJSON 清单单条 |
| `FilePlan` (game.rs:452) | `manifest`、`source_path` | 本地已匹配则给源路径（可跳过下载） |
| `DownloadProgress` (game.rs:385) | `downloaded`、`total`、`stage`、`current_file`、`file_index`、`file_count`、`verified_bytes` | 安装/校验/预下载进度 payload |
| `InstallStage` (game.rs:412) | `checking/comparing/downloading/verifying/repairing/applying/preloading/completed/error` | `DownloadProgress.stage` 取值 |
| `ActiveOperation` (game.rs:112) | `type`：`installing`/`verifying`/`repairing`/`switching` | 统一活跃操作枚举 |
| `GameStatus` (game.rs:151) | `is_installed`、`has_update`、`local_version`、`remote_version`、`has_preload`、`preload_installable`、`preload_version`、`preload_total_bytes`、`preload_completed`、`active_operation` | `check_status` 输出 |
| `FileScanResult` (game.rs:640) | `channel_detected`、`total_files`、`valid_files`、`corrupted_files`、`missing_files`、`existing_bytes`、`download_bytes`、`corrupted_file_list`(≤20)、`missing_file_list`(≤20) | `scan_install_dir` 输出 |
| `PayloadState` (game.rs:459) | `channel`、`version`、`manifest_sha256`、`file_count`、`total_bytes`、`updated_at`、`preload_version?`、`preload_completed` | 落盘的安装状态 JSON |

## 方法清单（必须完整）

### 模块级自由函数

| 方法 | 位置 | 说明（输入 → 做什么 → 输出） |
| --- | --- | --- |
| `is_archive_control_file`（私有） | L49 | 输入相对路径 → 判断是否包内控制文件（仅匹配包根下的 `package_files`/`delete_files.txt`/`patch.json`） → `bool` |
| `parse_delete_list`（私有） | L63 | 输入文本 → 按行解析相对路径，同时兼容 JSON 数组/对象形态 → `Vec<String>` |
| `pub fn cancel_download` | L103 | 无输入 → 置 `DOWNLOAD_CANCELLED` → 无返回 |
| `pub fn request_cancel_cleanup` | L108 | 无输入 → 置 `CANCEL_CLEANUP_REQUESTED`（须在 `cancel_download` 前调用） → 无返回 |
| `pub fn reset_download_cancel` | L112 | 无输入 → 复位下载取消标志 → 无返回 |
| `pub fn cancel_switch` | L116 | 无输入 → 置 `SWITCH_CANCELLED` → 无返回 |
| `pub fn reset_switch_cancel` | L120 | 无输入 → 复位切服取消标志 → 无返回 |
| `pub fn cleanup_staging_files` | L125 | 输入 `install_path` → **清空**官方 `launcher_tmp\<32hex>\{preload,decompress,download,predownload,tmp}` 内容但保留目录骨架、删除 `{path}.switch.download`、父目录下 `{stem}.staging.*`/`{stem}.switch.*`/`{stem}.backup.*` 目录、安装目录内所有 `.download` 文件 → 无返回（失败忽略） |
| `dir_has_files`（私有） | L173 | 输入目录 → 递归判断是否存在文件 → `bool` |
| `pub fn has_download_cache` | L181 | 输入 `install_path` → 扫官方 `launcher_tmp\<32hex>\{preload,decompress}` 是否有文件、父目录 `{stem}.staging.*`、安装目录内 `.download` → `bool` |
| `subtract_download_progress`（私有） | L4371 | 输入进度计数与字节数 → 饱和回退（重试/服务端忽略 Range 时修正计数） → 无返回 |
| `async fn download_single_file`（私有） | L4381 | 输入共享 `Client`、`url`、`dest_path`、`expected_md5`、共享 `dl_bytes`、`file_size`、`resume` → 流式写盘 + 流式 MD5 校验；`resume` 为真时保留 `.download` 分片并按 Range 续传 → `Result<(),String>` |

### `impl GameLauncherService` 方法

| 方法 | 位置 | 说明（输入 → 做什么 → 输出） |
| --- | --- | --- |
| `MultipartZipReader::new` / `Read::read` / `Seek::seek` | L221 | 将多个分卷文件作为一个可随机读取的 ZIP 输入流，无需拼接出完整归档副本 |
| `pub fn new` | L221 | 无输入 → 构造 API 客户端、下载客户端、空 `active_operation` 与容量 1 的 `write_gate` → `Self` |
| `pub fn write_gate` | L340 | 无输入 → 克隆 `Arc<Semaphore>`，供命令层串行化写安装目录的长任务 |
| `pub async fn has_active_operation` | L344 | 无输入 → 读锁判断 `active_operation.is_some()` → `bool` |
| `pub async fn set_active_operation` | L348 | 输入 `Option<ActiveOperation>` → 覆盖写入 → 无返回 |
| `pub async fn get_active_operation` | L352 | 无输入 → 克隆当前活跃操作 → `Option<ActiveOperation>` |
| `pub async fn get_latest_package` | L363 | 输入 channel 与可选本地版本 → 请求 `get_latest_game` 并只返回公开 `RemotePackage`（密钥不暴露给前端） |
| `async fn get_latest_package_with_cd_key`（私有） | L373 | 解析远端包、`patch`（分卷/整包/V2 字段）与 `pre_patch`，校验 URL 为 HTTPS → `(RemotePackage, Option<String>)`；**密钥取 `patch.cd_key`，`pkg.cd_key` 仅兜底**；同时算出 `patch_is_delta`（`v2_patch_info_url` 非空）供上层选路 |
| `pub async fn check_status` | L548 | 输入 channel + `install_path` → 获取补丁与密钥；`preload_installable = has_preload && cd_key 非空`，可安装时把 `has_update` 置真 → `GameStatus` |
| `pub async fn scan_install_dir` | L620 | 输入 channel + `install_path` → 取远程清单并比对本地文件存在性/大小/MD5（核心文件判定用 `channel.executable_name()` 与 `channel.data_dir_name()`） → `FileScanResult` |
| `fn read_local_version`（私有） | L718 | 解密 `config.ini` 并解析版本行 → `Result<String,_>` |
| `fn versions_equal`（私有关联 fn） | L740 | 规范化两个版本串并按数字段比较 → `bool` |
| `pub async fn fetch_manifest` | L759 | GET `{resource_base_url}/game_files`，计算 SHA-256 并解密 NDJSON → `(Vec<ManifestFile>, manifest_sha256)` |
| `fn parse_manifest`（私有关联 fn） | L796 | 解析并校验清单路径、MD5、size 与条目数 → `Vec<ManifestFile>` |
| `fn validate_path`（私有关联 fn） | L849 | 拒绝绝对路径、`.`/`..` 路径段及 Windows 保留名 → `Result<(),String>` |
| `async fn plan_updates`（私有） | L890 | 比对清单与本地文件并生成更新计划：先按「存在 + 大小一致」筛选，再对其中 ≤16MB 的文件并发计算 MD5，大文件仅按大小判断 → `Vec<FilePlan>` |
| `pub async fn install_or_update` | L1140 | 常规安装/更新：**补丁包优先**（加密分卷）→ **差量包兜底**（明文整补丁 zip）→ 清单比对逐文件；输入 `max_concurrent`、`resume` |
| `fn apply_staged_files`（私有） | L1623 | 将清单暂存内容逐文件复制到目标目录 |
| `pub async fn verify_and_repair` | L1648 | 并发检查文件并重新下载损坏文件；`resume` 控制修复下载的分片保留；返回校验结果 JSON |
| `pub async fn preload_download` | L2112 | 只下载 `pre_patch` 分卷到 **官方目录 `<InstallRoot>\launcher_tmp\<GameUUID>\preload`** 并逐卷校验 MD5（**不解压、不应用**，与官方预下载阶段一致）；分卷先写 `<名>.tmp`，校验通过才转正；官方留下的 `.tmp` 同名同 MD5 分卷会被直接收养 |
| `pub async fn install_preload` | L2370 | 取 `patch.cd_key` 后进入归档应用；`pre_patch` 缺失时退回 `patch` 分卷（正式发版后的兜底）。**`patch_is_delta` 为真时改走 `install_from_delta_archive`（hpatch 链路）**，不再按整文件包铺盘——预下载分卷与正式 `patch.patches` 是同一批文件，差量形态下包里是 `vfs_files/vfs_patch/*_patch`，必须结合本地 base 生成；分卷此时已在 `preload` 目录，V2 路径按「同名 + MD5」复用，不重新下载。`ERR_DELTA_ARCHIVE` 的兜底提示仅用于「服务端没标差量、包内却是 `_patch`」的元数据不一致场景 |
| `async fn install_from_archive_parts`（私有） | L2484 | **加密分卷链路**：分卷下载（含预下载复用）→ 解密解压 → 包内清单自检 → 控制文件过滤/delete 清单/原子替换 → 落状态 → 清理暂存 |
| `async fn install_from_whole_patch_zip`（私有） | L2647 | **差量包兜底链路**：下载明文整补丁 zip（`patch.url`，可断点续传 + MD5）→ 解压 → 自检 → 应用 → 落状态；暂存 `{install_path}.staging.wholepatch` |
| `fn extract_plain_archive`（私有关联 fn） | L2760 | 解压明文整补丁 zip（不需要密码）；仍拒绝 `_patch` / `vfs_files/vfs_patch` 条目 |
| `async fn download_parts_to_staging`（私有） | L2870 | 分卷并发下载；已存在且 MD5 一致跳过；可按「同名 + MD5」从官方 `preload` 或旧 `.staging.preload.*` 搬用（**同时接受成品名与 `.tmp` 名**） |
| `fn extract_encrypted_archive`（私有关联 fn） | L3024 | 用 `MultipartZipReader` + `cd_key` 解密解压分卷 ZIP；**发现 hpatch `_patch`/`vfs_files/vfs_patch` 条目即返回 `ERR_DELTA_ARCHIVE`** |
| `fn apply_extracted_files`（私有） | L3152 | 应用解压产物：跳过控制文件、`<目标>.hgtmp` 原子替换、校验写入长度 |
| `fn remove_deleted_files`（私有） | L3257 | 读取 `delete_files.txt`（先试固定 AES 解密、再按明文）→ 删除安装目录中的对应文件 |
| `fn read_archive_manifest`（私有关联 fn） | L3303 | 读取包内 `game_files` 并解密解析为新版清单 → `Option<(Vec<ManifestFile>, String)>` |
| `fn verify_archive_package_files`（私有关联 fn） | L3324 | 读取包内 `package_files`（加密 NDJSON）→ 对解压目录里存在的条目逐条校验 MD5，坏包返回 `Err` → `Result<usize,String>`（返回校验条目数） |
| `fn preload_part_file_name`（私有） | — | 根据分卷 URL 提取安全文件名，非法时回退到编号名 |
| `fn preload_part_tmp_path`（私有） | — | 生成下载中分卷的 `.tmp` 路径（官方两段式命名） |
| `fn prepare_official_preload_dir`（私有） | — | 复用/重建官方 `preload` 目录并写版本标记，同时触发旧布局迁移 |
| `fn resolve_game_uuid` / `derive_game_uuid`（模块级） | — | 解析官方 `launcher_tmp\<GameUUID>`：常量 → 目录探测 → 日志探测 → 确定性派生 |
| `OfficialUpdateState` + `read_official_update_state`（模块级） | — | 读取官方 `launcher_tmp\<GameUUID>\update_state.data`（**明文 JSON**：`uuid`/`dest_version`/`step`/`state`，`step`、`state` 夹逼 0..2）。**只读不写**：官方文件缺失即视为干净状态，写入若语义偏差会误导官方触发修复 |
| `fn migrate_legacy_preload`（模块级） | — | 把旧 `.staging.preload.*` 分卷搬进官方 `preload`（不覆盖已存在文件） |
| `fn preload_staging_dirs` / `cleanup_preload_staging`（私有） | — | 列出（新到旧，**同时覆盖官方 `preload` 与旧 `.staging.preload.*`**）与清理预下载目录 |
| `fn save_payload_state` / `load_payload_state` / `get_payload_state` / `save_preload_state` | L3448 | 读写 `game_state/{channel}.json` 与预下载状态（键就是渠道名，两个游戏天然分开） |
| `async fn batch_proxy_web`（私有） | L3554 | 批量代理请求并解析响应（含公告结构调试输出） |
| `pub async fn get_banners` / `get_announcements` | L3629 | 获取 Banner 与公告（各自带回落，见「公告内容回落」） |
| `async fn batch_proxy_web_raw`（私有） | L3668 | 批量代理并返回原始 `serde_json::Value` |
| `pub async fn get_notice_content` / `get_background_image` / `classify_media_type` | L3700 | 公告 + Banner + 侧边栏三合一请求（带回落）、背景媒体与媒体类型判定 |
| `async fn fetch_notice_parts`（私有） | L3767 | 按 `kinds`（`get_banner` / `get_announcement` / `get_sidebar`）发一次 `batch_proxy_web_raw` 请求 |
| `fn parse_notice_parts`（私有关联 fn） | L3797 | 从原始响应解析出 `NoticeParts`（banner / announcements / sidebars 三项） |
| `fn parse_sidebars`（私有关联 fn） | L3917 | 把 `get_sidebar_rsp` 的分组结构合并成扁平 `Vec<SidebarItem>`；解析失败只记日志并返回空表 |
| `pub async fn get_game_bulletins` / `get_game_bulletin_detail` | L7564 / L7681 | 终末地游戏内公告列表（聚合 `type=0`+`type=1` 合并去重）与详情（ammonia 清洗 HTML）；单元测试 `game_bulletin_tests` |
| `pub async fn switch_channel` | L4124 | 输入 `from_channel`、`to_channel`、`install_path`、`app` → 计算清单差异、下载差异文件、写盘前占用复检（Phase 2.5）、备份并应用（备份含将被覆盖的 MD5 差异文件；Phase 4 先写 `<目标>.hgtmp` 再 `rename`），支持取消/失败回滚 → `Ok(to_remote.version)` / `Err` |

> 模块级另有私有结构体 `NoticeParts`（L66）：`banners` / `announcements` / `sidebars` 三项的解析容器，让三个取数入口共用同一套解析与回落逻辑。

> 方法总数 56：模块级 12（含 2 个归档辅助）、`MultipartZipReader` 3、`GameLauncherService` impl 内 41（其中公开方法 19）。`download_file_with_resume` / `download_and_verify` 仍保留在代码中，但没有任何调用方（死代码）。

## 关键流程

### 版本检查与密钥来源（L351-528）
- `get_latest_package_with_cd_key` 请求体：`seq` + `proxy_reqs[{kind:"get_latest_game", get_latest_game_req{appcode, launcher_appcode, channel, sub_channel, version:<本地版本>}}]`。
- **必须上报本地版本**：不带版本时服务端返回 `patch: null`、`pre_patch: null`（全新安装只能走清单逐文件）；带版本时才可能给出补丁包与预下载包。
- 解析 `pkg.file_path`（资源根）、`patch`（分卷 + `cd_key` + V2 字段）、`pre_patch`（分卷，无密钥）；资源、补丁、预下载 URL 均强制 HTTPS。
- 密钥取值顺序：`patch.cd_key` → `pkg.cd_key`（历史兜底）；只留在后端，`RemotePackage` 不含密钥。

### 安装/更新（L1140-1621）
1. `checking` 阶段 → 读取本地版本 → 带版本请求远端包。
2. **V2 差量补丁优先（「更新只下补丁」）**：`patch_is_delta && has_patch && cd_key 存在 && patch_parts 非空` → 拉 `patch.v2_patch_info_url` 的明文 `patch.json`（用 `patch.v2_patch_info_md5` 校验）→ `install_from_delta_archive`。
   - 实测量级对比（终末地 1.6.4→1.7.2）：差量分卷 **6.89 GiB**；`pkg.packs` 整包 62.12 GiB；清单逐文件 **56.66 GiB**。差量路径**绝不回退**到清单/整包（回退即等于用户看到的「全量重下」），失败直接把错误抛给界面。
   - 索引解析失败（MD5 不符/结构异常）才继续走后续档位。
3. **补丁包（整文件形态）**：`has_patch && patch_parts 非空 && !patch_is_delta && cd_key 存在` → `install_from_archive_parts`（加密分卷 → 解密解压 → 自检 → 应用）。
   - 解压阶段仍会兜底检测 `_patch` / `vfs_files/vfs_patch` 条目（`ERR_DELTA_ARCHIVE`）→ 回退下一档；其它错误直接失败（暂存按 `resume` 保留）。
   - 没有密钥时只记警告并继续下一档（不静默失败）。
4. **差量包兜底**：`patch_is_delta && patch_whole_url 非空` → `install_from_whole_patch_zip`：下载**明文整补丁 zip** → `extract_plain_archive` → 自检 → 应用。失败再回退下一档。
5. **清单路径**：`fetch_manifest` → `plan_updates`（先大小、再对 ≤16MB 文件算 MD5）→ 下载到固定暂存 `{install_path}.staging.resume`（带 `.staging.resume.version` 标记）→ 全部成功后 `apply_staged_files` 应用 → 保存状态。
   - 这条路径与游戏无关：终末地清单 1669 条 / 67.9 GiB，明日方舟清单 14,020 条 / 24.27 GiB（实测官服 79.0.0），条目都是"游戏目录相对路径 + md5 + size"，`{file_path}/{path}` 直取。
6. 预下载产物（加密分卷）**不**在清单路径里按 `manifest.path` 复用（官方产物也不是游戏文件）；它的复用发生在加密分卷路径。
7. 失败/取消时：`resume` 为真且未要求清理 → 保留暂存与分片供下次续传。

### V2 差量补丁链路（`install_from_delta_archive` 及配套）
- **索引三类条目**（`V2PatchIndex.files`）：`patch[]` 非空 → 本地 base + hpatch 生成；`local_path` 非空 → 包内 `vfs_files/files/…` 整文件铺盘；两者皆空 → 包内**同名**条目直接铺盘。
- **必须同时收「清单独有条目」**：`patch.json` 是变更集而非完整清单。实测 434 个清单条目不在索引里；其中 `AntiCheatExpert/ACE-Base64.dll`(70 MB)、`CefView/dxcompiler.dll`(22 MB)、`CefView/libcef.dll`(216 MB)、`config.ini`(256 B) 都是**跨版本长度不变、内容变了**，只能靠包内同名条目补齐。`collect_wanted_entries` 因此额外接收 `manifest_only` 列表。
- **MD5 判定不能用长度兜底**：对「包内已提供该路径」的条目一律按 MD5 比对（`reconcile_with_manifest`），否则上面那几个等长文件会被当成已满足而漏更新。
- **前置探测**：先判断哪些条目本地已满足，结果集同时用于「不解包」与「不重复哈希」。**下载量估算复用同一个结果集**（`estimate_delta_download_bytes(..., Some(&satisfied))`）：早前实现先独立重扫一遍索引，其中对「长度一致 + 带 md5」的条目要逐个算 MD5——等于把同一批大文件重复读一遍。实测该函数纯属统计用途，重扫省掉后结果**逐字节一致**（有单测锁定）。
- **部署热循环不加锁**：worker 每次取条目都要查「是否已出错」，该判断用无锁的 `AtomicBool`（`has_error`）而非每次都去 lock `first_error`；具体错误串仍然由 Mutex 保护，只在真正失败时写一次。
- **整文件搬运不再重算 MD5**：`move_verified` 原实现 rename/复制之后把目标整读一遍算 MD5。该数据刚由解包器写出，且解包侧对每个产物路径做了唯一性检查（`seen_paths` 遇重复直接报错），本次部署内不可能被他人改写；调用方 `apply_delta_entry` 也已用 `size`+`md5` 判定过条目。实测（本机 NVMe，13.6 GiB 样本）这次重复整读耗时 **24.5 秒**，现已去掉，只保留一次 `stat` 长度校验（挡住复制被截断这类真 IO 故障）。内容正确性仍由部署末尾的 `reconcile_with_manifest` 与用户发起的「校验完整性」兜底。
- **只解需要的**：`extract_delta_entries` 只解收集到的条目（实测 532 条），而非整包全摊。
- **解包阶段就地打补丁（免落盘）**：小补丁（≤ `DELTA_INLINE_PATCH_MAX` = 8 MiB、且补丁链只有**单段**）在解包 worker 内解密到内存后**直接**调 `hpatch::apply_patch_in_memory_to_file` 生成目标文件，不再「写进 `.delta` → 部署时 `fs::read` 读回来」走两趟磁盘。大补丁与多段链仍落盘，由部署阶段处理。两类条目的分流点在 `plan_delta_tasks` / `DeltaTask`（`Skip` / `InlinePatch` / `ExtractPatch` / `Verbatim`）。
  - 已内联的条目由 `DeltaExtractOutcome.inlined` 带回部署阶段并**跳过 apply 主分支**（否则它会去找一个从未落盘的补丁文件而报「补丁缺失」），但仍参与 base 引用计数释放与进度累计。
  - 内存受**全局预算**约束：`apply_inline_delta` 开工前先向 `try_reserve_inline_memory` 申请额度（按可用内存 15%，夹在 24 MiB–512 MiB），申请不到就退回落盘路径，避免并发内联把内存打穿。
- **并发按 CPU 与可用内存自适应**：`resolve_deploy_workers` 取 `min(用户请求, 逻辑核×2, 可用内存×35% ÷ 每 worker 常驻 9 MiB)`，下限 2。`MAX_DEPLOY_WORKERS`(128) 只是**硬上限**，`install_preload` 不再写死 128。
  - 依据：实测 15 GB 机器、可用 3.7 GB 时，开满 128 worker（每个持有 8 MiB base 缓冲）会触发换页，解压速度反而塌到 **20 MB/s**。`OLD_READ_CHUNK` 因此**保持 4 MiB**（不放大到 8 MiB）。
- **按体积降序调度（LPT）**：解包与部署都先把待处理条目按体积从大到小排序再取号。按中央目录顺序取号时，大条目一旦排在尾部，最后只剩一两个 worker 在啃 GB 级文件，其余空转——这正是「后半段速度突然掉下来」的来源。
  - 解包侧的排序键**不是 zip 条目体积**，而是 `delta_zip_entry_cost` 给出的**真实 IO 开销**（内联补丁 = `base_size + size`，落盘条目 = zip 体积）。原因见下节「解包进度的真实口径」。
  - 部署侧的排序有两个键：先按「是否被别的条目当作 base 读过」升序（false 优先），再按体积降序。索引里存在 `base_file == 另一个条目的 name` 的自覆盖形态（实测明日方舟 79.0.0→80.0.0 有 1463 条），这类路径既是某条目的产物、又是另一条的 base；把会被当 base 的目标压到队尾，可避免「A 已把 base 覆盖掉、B 才去读」。
- **并行**：解包与部署各用 `resolve_deploy_workers` 个线程；每个 worker 各自打开一份 `MultipartZipReader` + `ZipArchive`，无共享游标。部署并发安全依据：索引内目标路径唯一；补丁 base 与目标集合的交集实测为「只有自覆盖（base == 自己），没有跨条目依赖」。
- **包内控制/元数据文件永远解出来**：`game_files`、`verify_files`、`delete_files.txt`、`package_files`、`patch.json` 既不在 `wanted`（`patch.json` 不描述它们）、也不在游戏清单里（清单不自引用自己）。早期实现只按 `wanted` 过滤，把这批整条丢掉了，实测后果：
  - `delete_files.txt` 缺失 → **412 个旧文件没人删**（约 350 MiB 残留，`Bundles/xxx.<hash>.ab` 被重命名成 `Bundles/xxx.ab`，旧的带 hash 版本留着）；
  - `game_files` 缺失 → 安装目录停在旧版 **16 B** 占位壳（新版是 2.3 MB 的加密 NDJSON）；
  - `verify_files` 缺失 → 停在旧版 378 KB（新版 1.4 MB）。
  名单定义在 `DELTA_ARCHIVE_METADATA`；`game_files` / `verify_files` 解出来后由 `place_archive_control_files` **铺到安装目录**（它们在 `is_archive_control_file` 里不算控制文件，不会被 `apply_extracted_files` 跳过），其余只作包内元数据。
- **只读目标文件也能替换**：`replace_file` 先试一次 `rename`，失败且目标带只读位时清掉只读再试。Windows 上 `MoveFileEx` 覆盖只读文件返回 `os error 5 (Access is denied)`——从备份盘/别的机器拷来的安装目录、杀软加固、镜像还原都会带上只读位，旧实现会让**整次更新**在第一个这种文件上失败（实测明日方舟 79.0.0→80.0.0 在 `ark_odc_act53side_main.ab` 上挂掉）。

- **实测（2026-12-03，明日方舟 B 服 79.0.0 → 80.0.0，可信）**：`applying` **47–52 s** 完成 **真实 IO 33.26 GiB**（`applying total` = 33.26 GiB，与解包声明一致，无跳过/降级）。场景是 13989 条索引、4586 条已满足、9403 条待处理（8929 内联补丁 + 474 落盘）。全程下载只用了预下载复用的 2 个分卷（1242908876 B），没有额外流量。
  - **旧数字（勿引用）**：曾在一台 NVMe 机器上得到「`applying` 4.83 GiB / 11.1 s（约 445 MB/s）、三年于官方」，但**该测试无效**——测试目录的大文件已是 1.7.2，被探测阶段判为「已满足」而跳过，实际工作量比 `extract` 声明的少了约 3.2 GiB。同机官方启动器解压 8.6 GiB 用时 63 s（约 140 MB/s）本身可信，但两者**不可直接比较**。
  - **判断测试是否可信的方法**：核对 `applying total` 与 `[v2] extracting ... bytes of real work planned` 是否相等。不相等说明有条目被跳过或降级。
  - **另一类陷阱**：`Verbatim` 整文件走同卷 `rename` 零拷贝，会让吞吐虚高到 GB/s 级，那只反映文件系统元数据速度，不反映解压/打补丁能力。

#### 解包进度的真实口径（「卡在 99% 不动」的根因）
`extract_delta_entries` 的进度分母**不能是 zip 条目体积**。小补丁（≤ 8 MiB）走内联打补丁：zip 里只有几十字节的补丁数据，worker 却要**整读一遍 base、再整写一遍目标文件**。

实测（明日方舟 79.0.0→80.0.0，13989 条）：

| 类别 | 条目数 | zip 体积 | 真实 IO |
|---|---|---|---|
| 内联补丁 | 8929 | 0.15 GiB | 30.84 GiB（读 base 15.4 + 写目标 15.4） |
| 解包落盘 | 474 | 0.90 GiB | 0.90 GiB |

按 zip 体积算分母时，占全场 **97%** 的工作在进度条上只值 **0.49%**：进度会在大头开始**之前**就冲到 99%，之后长时间纹丝不动。按当前 LPT（zip 体积降序）实测：进度到 99.0% 时真实进度只有 **25.7%**（还剩 23.6 GiB），99.9% 时是 30.3%。

修复后口径统一在 `delta_zip_entry_cost`：
- 内联补丁：`base_size + size`（与 `apply_inline_delta` 记账的 credit **同源**）；
- 落盘条目：zip 条目体积（与写入循环的字节数一致）。

于是 `downloaded` 最终正好等于 `total`，进度与耗时成正比。

#### 解包与部署之间的进度连续性
两段原本各用各的分母：解包结束把进度顶到 100%，部署又从 0 重新开始（产物全是同卷 `rename`，几秒走完），界面会先「100%」再「0%」再跳完。
现在 `install_from_delta_archive` 把两段合成一把尺子：`extract_done`（解包实际字节）+ `estimate_apply_work_bytes`（apply 还要写出的字节）= `combined_total`，apply 阶段以 `extract_done` 为基准往后推进，`downloaded` 全程单调递增。

#### 部署第二阶段（apply）的进度口径与性能
`apply_delta_entries` 把「探测阶段判定不满足」的条目并行应用。两个曾影响观感与耗时的点：

1. **进度分母按大小加权**（不是按文件数）。454 个要处理的条目里绝大多数是几百 KB 的小文件，而 VFS 分块单条可达 **1536 MB**。按「1 个文件 = 1 份」算的话，前 450 个小文件几秒钟就推完 99%，最后几个大文件却要几分钟——用户看到的就是「最后一点点怎么都走不完」。现在 `work_bytes = Σ size`（只统计未满足条目），`downloaded/total` 都报字节；`file_index/file_count` 仍报条目数，供「N / M」文字显示。
   - 文件大小全部来自索引/清单里已有的 `size` 字段，**不需要额外磁盘查询**。
   - 若索引里 size 全为 0（异常数据），自动退回按条目计数（`by_bytes` 判定），避免分母为 0 导致进度条不动。
2. **大文件内部也上报进度**：`hpatch::apply_patch_files_with_progress` 在每个 4 MiB 写块边界回调 `(written, total)`，`apply_delta_entries` 用「本 worker 增量」累加进全局 `reported_bytes`（`AtomicU64`，单调递增），因此一个 1536 MB 的分块内部进度条也会平滑推进，而不是最后几秒纹丝不动。
3. **进度分母必须是待处理条目数**，不是索引总长度。探测阶段已判定 `satisfied.len()` 条达标并直接跳过（实测 781/1235），若分母仍用 `index.files.len()`，进度条到 `(1235-781)/1235 = 36.8%` 就跳到下一阶段——用户看到的「36%」正是这个。
4. **不重复做本地判定**：`apply_delta_entry` 内部原本还会调一次 `delta_entry_satisfied_locally`，而该函数对「有 `local_path` 且带 md5」的条目会把本地文件**整读一遍算 MD5**。能进入 apply 的条目已经被探测阶段判为不满足，结论必然一致，这一遍是纯浪费。现在由调用方传 `known_unsatisfied = true` 跳过。

**hpatch 热循环 IO（实测最大单点开销）**：`apply_patch_files_with_cancel` 原来每个 4 MiB 分块都无条件 `seek(SeekFrom::Start(..))`，即使相邻块在文件里连续；这会让内核把顺序预读重置掉。改为跟踪 `old_cursor`、**仅在目标位置与游标不符时才 seek**，顺序段退化为纯 `read`。输出侧同时改用 `BufWriter`。

实测（本机 NVMe，真实游戏文件）：

| 文件 | 每块 seek | 跳转才 seek | 提速 |
| --- | --- | --- | --- |
| `GameAssembly.dll` (280 MiB) | 102.1 ms / 2741 MiB/s | 48.8 ms / 5735 MiB/s | **2.09x** |
| `Qt5WebEngineCore.dll` (108.7 MiB) | 41.2 ms / 2622 MiB/s | 18.8 ms / 5755 MiB/s | **2.20x** |

两次读取的字节数完全一致（`golden_patch_matches_expected_md5` 等 9 个 hpatch 测试全过，产物 MD5 不变）。

#### 去掉冗余 IO：解压自检与整文件应用（把 4 倍 IO 降到 1 倍）
一次 8.6 GB 的部署曾经产生 **34.4 GB 读写**，冗余 4 倍：

| 环节 | 原成本 | 现处理 |
| --- | --- | --- |
| 解包写 `.delta` | 8.6 GB 写 | 不变（必要） |
| `package_files` 全量自检 | **8.6 GB 纯读**（逐文件 MD5） | 换成 `check_extracted_sizes`：只 `stat` 比长度，O(条目数)、不读内容 |
| apply 读 `.delta` + 写游戏目录 | **8.6 GB 读 + 8.6 GB 写**（流复制） | 同卷 `rename`，**零数据搬运** |
| **合计** | **34.4 GB** | **8.6 GB** |

- **自检为什么可以降级**：`verify_archive_package_files` 能发现的问题（解压产物损坏 / 坏包）在部署收尾的 `reconcile_with_manifest` 与用户主动的「校验完整性」里本来就会按**最终清单**再校验一次；中途全量重读一遍属于重复劳动。原函数保留（标 `#[allow(dead_code)]`）供诊断用。
- **应用为什么能 rename**：解压产物落在 `<InstallRoot>\launcher_tmp\<UUID>\decompress\.extracted`，与最终位置**同一个卷**（`launcher_tmp` 就在安装目录内）。跨卷场景（用户把 `launcher_tmp` 指到别的盘）自动回退 `fs::copy`。
- **应用改为并行**：原来 `apply_extracted_files` 是单线程顺序流复制，128 核机器上只用一个核。现在按 `MAX_DEPLOY_WORKERS` 并行，每个 worker 只碰自己的 (源, 目标) 对；目标路径在包内唯一（解压器 `seen_paths` 已拒绝重复）。

#### 并行化清单（所有能并行的地方）
部署链路上凡是「条目之间彼此独立」的循环都已改成 `std::thread::scope` 线程池 + 无锁工作队列（`AtomicUsize` 取号、`AtomicBool` 出错标志、`Atomic*` 计数），并发度统一受 `MAX_DEPLOY_WORKERS`（128）约束，且不超过条目数：

| 阶段 | 函数 | 原状态 | 现状态 |
| --- | --- | --- | --- |
| 前置探测（逐条比 size/MD5） | `install_from_delta_archive` 内的 probe | 单个 `spawn_blocking` **串行**遍历整份索引 | 并行；这是「第一阶段后期速度骤降」的主因（大文件 MD5 串行读盘） |
| 解包 | `extract_delta_entries` | 已并行 | 不变 |
| 应用（打补丁/搬运） | `apply_delta_entries` | 已并行 | 统计改原子，去掉逐条 lock |
| 整文件铺盘 | `apply_extracted_files` | **单线程流复制** | 并行 + 同卷 `rename` 零拷贝 |
| 清单安装暂存应用 | `apply_staged_files` | **单线程 `fs::copy` 循环** | 并行 |
| 清单对账判定 | `reconcile_with_manifest` 的前置扫描 | **串行**逐条 MD5 | 并行（结果写定长槽位，无需加锁） |
| 清单对账执行 | 同上 | 10 并发 `JoinSet` | 不变 |
| 按 `delete_files.txt` 删除 | `remove_deleted_files` / `remove_delta_deleted_files` | **串行 `remove_file`** | 并行 |

**为什么探测并行收益最大**：`delta_entry_satisfied_locally` 对「长度一致 + 带 md5」的条目会把本地文件整读一遍算 MD5（`GameAssembly.dll` 单文件 280 MiB）。串行跑 1235 条索引时，这一遍是纯单线程读盘，正是用户看到的「第一阶段后期变慢」。

**一致性保证**：并行只改变执行方式，不改变判定结果——`parallel_probe_matches_sequential_verdict` 单测用同一批条目分别跑串行与并行，断言两者得到的满足集合完全相同。

#### 大文件不做 MD5 预判（「SSD 持续 300 MB/s 却不知数据从哪来」的根因）

`delta_entry_satisfied_locally` 对「带 `local_path` + 带 md5」的条目会整读本地文件算 MD5，原注释假设「这类文件通常很小（几百字节~几十 KB）」。**这个假设对 VFS 分块完全不成立**：

| 实测（终末地 1.7.2） | 数值 |
| --- | --- |
| VFS 分块数量 | 1292 个 |
| VFS 目录合计 | **69 GB** |
| 最大单块 | **1536 MB** |

于是探测阶段（`probe`）与清单对账的判定阶段（`reconcile` verdict）各自会把整个目录读一遍——**两遍合计最多约 138 GB 的纯读**，这就是那 300 MB/s 持续读的来源，而原始 payload 只有 8.6 GB。

现在引入 `LOCAL_MD5_PROBE_MAX = 64 MiB`：超过阈值的本地文件**跳过 MD5 预判**，直接判为「需要处理」，交给 apply 阶段正常重写。

- **正确性不受影响**：这些文件本来就要被重新搬入；内容正确性由补丁产物/搬运后的长度校验、以及收尾的统一校验兜底。
- **阈值取 64 MiB**：足以覆盖真正属于「长度不变但内容变了」的那类坑（`*.blc` 等实测几百 KB），同时把大分块排除在预判之外。
- 两处判定（`delta_entry_satisfied_locally` 与 `reconcile_with_manifest` 内的 verdict 扫描）都套用同一上限。

**另外两处对账冗余**：

| 位置 | 原实现 | 现实现 |
| --- | --- | --- |
| 对账搬运 | `copy_verified` 流式**读+写**复制 | `move_verified` 同卷 `rename`，**零数据搬运**（跨卷自动回退复制） |

#### 128 线程与锁竞争

`MAX_DEPLOY_WORKERS` 由 64 提升到 **128**（前端 `MAX_DEPLOY_THREADS` 同步）。为了让它不被锁拖垮，`apply_delta_entries` 的统计从 `Mutex<DeltaApplyStats>` 改成一组 `AtomicUsize/AtomicU64` 计数器——否则每个条目都要 lock 一次，条目很小、处理极快时会退化成串行。错误标志早已是无锁 `AtomicBool`。

**解包热循环的隐藏锁（「第二阶段第 400 个文件开始变慢」的真因之一）**：`extract_delta_entries` 的 worker 循环里曾写成

```rust
if first_error.lock().map(|e| e.is_some()).unwrap_or(true) { return; }
```

即**每取一个条目都要 lock 一次 `Mutex`**。128 个 worker 全部在同一把锁上排队，实测表现为「CPU 只占 101%（单核）、128 线程形同虚设」。现在改用无锁 `AtomicBool has_error`：worker 每轮只做一次 relaxed load，只有真正出错时才去 lock 写错误串。

> 排查方法：`deploy workers=128` 却只有单核 CPU 占用，几乎必然是热循环里残留了 Mutex。用 `Select-String 'first_error.lock'` 通检一遍即可。
- **补丁生成**：`apply_one_delta` 校验 base 的 `base_size` + `base_md5` → `utils::hpatch::apply_patch_files` → 校验产物 MD5 → `rename` 覆盖。
- **逐文件回收 base**（`release_base`，对齐官方 `RecordBaseRefCountDecrement`）：打完一个补丁立刻按引用计数释放其 base，计数归零即删。**不能等全部打完再删**——那样峰值占用是「旧版 + 新版」两份（实测约 140 GB），磁盘会爆。`reclaim_delta_bases_leftover` 只做收尾兜底。
- **清单对账**：`reconcile_with_manifest` 在差量应用后按最终清单补齐残余（实测为 `devicehelper.dll` / `GameAssembly.dll` 等，共 509 MB）。

#### 清单对账的阶段标签与进度（曾经误报「下载中」）
`reconcile_with_manifest` 的 `pending` 里**绝大多数文件包内已经提供**，直接从 `.delta` 解包目录搬过去即可，一个字节都不联网；只有极少数真正缺的才去 CDN 取。早期实现只在「真下载」的条目上发 `downloading`，而搬运分支完全不发进度，于是用户看到「下载中…」/「校验中…」却零网络请求、硬盘狂转——正是把本地搬运误报成了下载。

现在的约定：

| 分支 | 阶段 | 进度口径 |
| --- | --- | --- |
| 分派前（先声明阶段） | `verifying_local` | `0 / local_bytes_total`（只统计包内可提供的字节） |
| 从 `.delta` 本地搬运 | `verifying_local` | 累加**字节**（`downloaded / total`），`file_index/file_count` 同步 |
| 真正联网补取 | `downloading` | `downloaded` 恒 0、`total` = 待下载字节（按字节进度跟 `counter`） |
| 收尾 | `verifying_local` | 推到 100%，避免停在半格 |

同时去掉了同一份数据的**二次哈希**：判定循环里已经对「长度一致 + 包内有该路径」的本地文件做过 MD5，搬运时把结果记进 `verified_ok`，`copy_verified` 传空 md5 跳过对源文件的再次整读（大文件尤其明显）。`copy_verified` 的长度校验仍然保留。
- 实测：终末地 1.6.4→1.7.2 全流程成功（下载 6.89 GiB / 约 7 分钟），产物对 1.7.2 清单 **1669 条逐条 MD5 全部通过**，磁盘占用不升反降（base 回收生效）。

### 补丁/预下载归档应用（分卷链路）
- 暂存：加密分卷用 **`<InstallRoot>\launcher_tmp\<GameUUID>\decompress`**（分卷 + `.extracted`；差量路径用 `.delta`）；明文整包用同目录下 `wholepatch\`（`patch.zip` + `.extracted`）。
- 分卷复用顺序：本暂存已完整 → 官方/旧预下载目录里同名且 MD5 一致（**同时试成品名与 `.tmp` 名**；`rename`，跨卷失败则 `copy` + 复验）→ 重新下载。**复用命中也必须把文件落到最终名**（否则后续 `MultipartZipReader` 找不到分卷）。
- 解压：`MultipartZipReader` 顺序拼接分卷 → `ZipArchive::by_index_decrypt(cd_key)`；进度分母用实际条目解压总量；未加密条目会被自动按无密码读取（实测 `by_index_decrypt` 对明文条目忽略密码）。
- **自检**：用包内 `package_files` 核对解压产物 MD5（只校验存在的条目），失败即拒绝应用。
- 应用：跳过 `ARCHIVE_CONTROL_FILES`；每个文件先写 `<目标>.hgtmp`，长度校验通过后 `rename` 覆盖；最后按 `delete_files.txt` 删除旧文件。
- 落状态：优先用包内 `game_files`（解密 NDJSON）作为新版清单与 SHA-256，缺失时回退远端 `fetch_manifest`。
- 成功后清理补丁暂存与预下载暂存，并把预下载完成标记复位（`save_preload_state(channel, version, false)`）。

### 校验与修复（L1584-2046）
- 扫描安装清单中的缺失、大小不符及 MD5 不符文件，并并发下载修复；`quick=false` 时执行完整 MD5 校验。
- 修复下载同样使用 `download_single_file`，`resume` 决定取消后是否保留 `.download` 分片。

#### 取消必须立刻生效（曾经「打断校验很迟钝」）
`verify_and_repair` 会为**每个清单条目**各 spawn 一个任务（终末地 1600+、明日方舟 14000+），并发度由 `launcher_verify_threads` 限制。旧实现里任务的第一行是 `sem.acquire().await`，**抢到 permit 之后**才检查 `DOWNLOAD_CANCELLED`：

- 点取消时只有正在跑的那几个任务能立刻看到标志；
- 其余上千个任务仍在信号量队列里排队，要**逐个被放行**才会发现「已经取消了」，期间硬盘继续全速读；
- 清单越大，迟钝越明显——这正是用户感受到的「打断校验要等很久」。

现在的约定（检查与修复两个阶段一致）：

| 环节 | 行为 |
| --- | --- |
| 任务入口 | **先查 `DOWNLOAD_CANCELLED`**，命中直接 return，不碰 permit、不产生任何 IO |
| 抢到 permit 后 | **再查一次**（排队时间可能很长），命中则 `drop(permit)` 后退出 |
| MD5 计算 | `verify_md5_with_cancel` 每读满 4 MiB 检查一次，正在算的文件最迟下一块退出 |
| 收尾 | 取消时 `JoinSet::abort_all()` 再排空，`JoinError::is_cancelled()` 视为正常，不打 error 日志 |
| 进度推进 | 被取消的任务仍补记 `entry_size` / 计数，进度条不会倒退或卡格 |

`cancel_download()` 本身只写一个 `AtomicBool`（`SeqCst`），不做清理、不阻塞；带路径的清理由 `launcher_cancel_download` 在置位后另行调用 `cleanup_staging_files`。

### 预下载（L2048-2304）
- `preload_download`：读取本地版本 → 取/复用 `pre_patch` 分卷信息 → 版本标记暂存目录 → 并发下载并逐卷 MD5 校验 → 写 `save_preload_state(completed=true)`；**不做解压**。
- 阶段取值：进行中 `stage = "preloading"`（`InstallStage::Preloading`），终态 `completed` / `error`；前端按 `stage === "preloading"` 把进度画在预下载按钮上。

#### 本地已有预下载分卷时显示「正在校验本地文件」（`verifying_local`）
`download_parts_to_staging`（正式更新的分卷链路，L4758）优先复用本地分卷：本暂存目录成品名 / `.tmp` 名、官方 `preload` 目录、旧 `.staging.preload.*`。命中时**一个字节都不联网**，但历史上统一报 `stage = "downloading"`，界面于是显示「下载中…」，用户以为在走全量下载而反复取消。

现在按「本地有无可复用分卷 + 是否已发起联网请求」决定阶段：

| 条件 | 阶段 | 前端文案 |
| --- | --- | --- |
| 本地有分卷（`has_reusable_parts` 为真）且 `network_started == 0` | `verifying_local` | 「正在校验本地文件…」+ 副标「正在核对本地已有的预下载文件，不会重新下载」 |
| 任一任务真正走到 `download_single_file_with_slices`（`network_started > 0`） | `downloading` | 「安装中…」/进度轮播 |
| 本地无任何分卷 | `downloading`（首条进度就是下载） | 同上 |

- `has_reusable_parts(parts, staging_path, reuse_dirs)`：只做 `metadata().len() > 0`，**不做 MD5** —— 哈希 1 GiB 要好几秒，而那几秒恰恰正是需要如实显示「校验中」的时候。它只是给用户看的阶段标签，真正的可用性仍由逐卷 MD5 判定。
- 进度口径：`verifying_local` 的分子是 `downloaded`（已核对/已搬移的字节），不是 `verified_bytes`。
- `install_from_archive_parts` 的首条进度也用同一判定（`initial_stage`），避免开头先闪一下「下载中」。
- 可安装条件：`has_preload && cd_key 非空`（即正式发版、`patch` 下发后）；后端 `install_preload` 会再次校验密钥，缺失即拒绝。
- 预下载分卷是 WinZip AES 加密的官方补丁分卷（`.zip.001`…），与应用阶段消费的是同一批文件。
- **两种包形态走两条链路**（`install_preload` 按 `patch_is_delta` 分流）：

  | 包形态 | 链路 | 说明 |
  | --- | --- | --- |
  | 整文件包（`v2_patch_info_url` 为空） | `install_from_archive_parts` | 解密解压后条目即最终文件，直接铺盘 |
  | **差量包（`patch_is_delta`）** | **`install_from_delta_archive`** | 包内是 hpatch `_patch` 数据，必须结合本地 base 生成，并按 `patch.json` 三类条目并行处理 |

  早期实现缺这条分流，导致「预下载完成后点安装」必定失败，并给出「改用 Update」的提示——而 Update 走的正是同一条 hpatch 路径，等于把人绕回原地。

### 公告与侧边栏（L3668-3972）
- `get_notice_content` 一次 `batch_proxy_web_raw` 请求带上 `get_banner` / `get_announcement` / `get_sidebar`，分别解析为 `banners` / `announcements` / `sidebars`（解析集中在 `parse_notice_parts`，右侧栏由 `parse_sidebars` 解析）。
- `parse_sidebars` 抹平官方数据的两种形态（`pic.url` + `jump_url` 与 `sidebar_labels[0]`），规则是「条目自身优先、缺失回退第一条 label」。

#### 公告内容回落（分项独立）
线上实测（`web/batch_proxy`，2026-11-08）各渠道三项内容条数：

| 渠道 | banner | 公告 tabs/条数 | 右侧栏 |
| --- | --- | --- | --- |
| 终末地 官服 | 9 | 3 / 20 | 9 |
| 终末地 B服 | **0** | **0 / 0** | **0** |
| 终末地 国际服 | 8 | 3 / 15 | 7 |
| 终末地 GooglePlay | 0 | 3 / 15 | 7 |
| 明日方舟 官服 | 8 | 2 / 9 | 7 |
| 明日方舟 B服 | **0** | **0 / 0** | **0** |

B 服三项全空（官服参数与 B 服参数都查过），因此**取到空结果时用回落渠道补**：
- 回落渠道由 `GameChannel::notice_fallback_channel` 给出：B服 → 同游戏官服（`bilibili` → `official`、`arknights_bilibili` → `arknights`）、GooglePlay → Global；主渠道返回 `None`。
- **三项各自独立判断**：只补缺的那一项，不整份替换（万一某渠道只有公告没有右侧栏，另一项仍保留本渠道的内容）。
- 请求参数不做预先替换：先用渠道自己的 appcode/channel/sub_channel 请求，拿到空才回落到回落渠道再请求一次。
- `get_banners` / `get_announcements` 走同一套逻辑，各自只补自己那项。
- 背景图（`get_main_bg_image`）**不走回落**：实测 B 服背景图是有的（与官服不同的图），Global 与 GooglePlay 的背景图也不同，保持本渠道的。
- 回落请求失败只记日志（`safe_eprintln!`），不覆盖已取到的内容、不让整个请求失败。

#### 游戏内公告（game-hub bulletin，与上面的启动器公告不同源）
- 接口：`GET https://game-hub.hypergryph.com/bulletin/v2/aggregate`（列表，`hideDetail=1`）与 `GET /bulletin/detail/{cid}`（详情），参数带 `code=endfield_5SD9TN`、`platform=Windows`、`lang`；请求带 `Origin/Referer: https://ef-webview.hypergryph.com` 头，**不需要 `u8_token`**。
- 参数映射 `game_bulletin_params`：官服 `channel=1&subChannel=1&lang=zh-cn`、B 服 `2/2/zh-cn`；国际服 / GooglePlay 因 `channel=6` 与该 CN `code` 不匹配（接口返回 1500），改取 `channel=1&subChannel=1&lang=en-us` 英文公告；明日方舟渠道直接返回空列表。
- 聚合分 `type=0`（活动/新闻/更新列表）与 `type=1`（版本说明/声明/指引等），两个请求并发执行，单边失败时保留另一边结果并记日志，双边都失败才报错；按 `cid` 去重后稳定排序（`focus=true` 在前）。
- 详情 `displayType` 为 `rich_text`（`data.html` 富文本）或 `picture`（`data.url` 大图 + `data.link` 落地链接）。`sanitize_game_bulletin_html` 用 `ammonia::Builder` 白名单清洗（仅放行 `http`/`https` scheme，`link_rel=noopener noreferrer nofollow`），前端点击 `<a>` 拦截后统一走 `openInAppBrowser`。

### 渠道检测与切换
`switch_channel` 依次做**游戏进程预检（Phase 0）**、比较两渠道清单、下载差异文件、**写盘前占用复检（Phase 2.5）**、备份并移除旧渠道文件、应用新渠道文件、清理暂存；切换期间检查取消标志并尝试回滚。

**Phase 0 进程预检**：游戏进程在跑（含伴生组件占用文件）时 Phase 4 覆盖写入会拿到 os error 32，所以任何阶段开始前先用 `process::exists_once` 检查游戏进程，在跑即拒绝并返回可读错误。

**Phase 2.5 占用复检**：下载可能持续很久，期间用户可能把游戏打开。Phase 2 下载完成后、Phase 3 动文件前再用 `dir_lock::check_files` 扫一遍关键文件；命中时返回 `LOCKED_BY:进程名 (PID n)|…`、清掉 `.switch.download` 暂存并走终态事件——此时还没删任何文件，目录保持 `from_channel` 完整状态。

**终态事件**：Phase 1 起（`set_active_operation` 已置切换态）的所有失败/取消路径都先 emit `phase: "error"` 的 `launcher://switch-progress` / `launcher://progress` 再返回 `Err`——前端 `localActiveOp` 只在收到终态或组件重挂时清空，缺这一步界面会永远卡在「切换中」。Phase 0 的拒绝发生在置位之前，不发终态。

**两个游戏都支持换服**（实测 2026-11-08，明日方舟官服 vs B 服清单 diff）：

| 差异类别 | 文件数 | 体积 | 内容 |
| --- | --- | --- | --- |
| B 服独有 | 71 | 186 MB | `BLPlatform64/`（B 服渠道 SDK + CEF 内嵌浏览器） |
| 官服独有 | 4 | 1.9 MB | `hgsdk.dll`、`devicehelper.dll`、`sdkdata/sdk_hgsdk_config.*` |
| 同路径不同 MD5 | 32 | 520 MB | `Arknights.exe`、`config.ini`、`U8SDK.dll`、`u8_channel.dll`、`GameAssembly.dll` 等 |

即明日方舟换服一次约下载 706 MB、删除 1.9 MB；切换后 `config.ini` 的 channel 随包更新，`launcher_detect_channel` 的识别自动跟随。旧结论「明日方舟渠道差异不在清单里」系推断错误，已被实测推翻。

**备份范围（Phase 3）**：备份「对方渠道没有的文件」+「将被覆盖且本地存在的 MD5 差异文件」（覆盖型只留副本不删原文件，删除型照旧移走）。反向切换时 Phase 2 可命中「Reusing backup」快速路径，官↔B 来回切第二次起只需下载对方独有的 ~186 MB。Phase 3 的 copy/delete 失败也会整体回滚（`rollback_switch_backups` 把已移走的删除型文件放回），不会留下删到一半的目录。

**应用失败回滚（Phase 4）**：每个文件先写 `<目标>.hgtmp`、成功后再 `rename` 覆盖（失败时目标文件保持原样，不会留下半写文件）。任一文件失败（典型：os error 32 文件被占用）时整体回滚——当前失败文件与已覆盖文件从备份还原、已删除文件从备份放回，目录回到 `from_channel` 完整状态；sharing violation 会再查一次 Restart Manager，把真正的占用进程以 `LOCKED_BY:` 附在错误里（前端渲染为可读 message），而不是让用户对着匿名 os error 32 猜。

### 游戏进程与磁盘辅助（位于 `commands/launcher.rs`）
启动/检测/终止游戏、检测渠道、检查可执行文件和查询磁盘空间由对应 launcher command 处理，不属于本服务。

### 远程接口
- `POST https://launcher.hypergryph.com/api/proxy/batch_proxy`（国际服 `launcher.gryphline.com`）：请求 `get_latest_game`，读取 `pkg.file_path`、`patch`、`pre_patch`。
- `POST .../api/proxy/web/batch_proxy`：Banner、公告、右侧栏（`get_sidebar`）与背景信息。
- `GET {resource_base_url}/game_files`：加密清单；`GET {resource_base_url}/{manifest.path}`：安装/修复文件（免签名直取）。
- `GET {patch.patches[].url}`：补丁/预下载分卷（WinZip AES，需要 `cd_key`）。
- 要取到 `patch` / `pre_patch`，`get_latest_game` 请求必须携带本地版本。

### 本地路径与持久化
- 清单安装暂存：`{install_path}.staging.resume` + 版本标记 `{install_path}.staging.resume.version`（逐文件安装链路，未改动）。
- 补丁归档暂存：**`<InstallRoot>\launcher_tmp\<GameUUID>\decompress`**（含 `.extracted` 解压目录；明文整包在 `decompress\wholepatch`）。
- 预下载暂存：**`<InstallRoot>\launcher_tmp\<GameUUID>\preload`**，含 `.preload_version` 标记与分卷（下载中带 `.tmp`）；正式更新时被补丁路径复用。
- 官方布局兼容：`launcher_tmp\<GameUUID>` 的 GameUUID 由 `resolve_game_uuid` 解析（已知常量 → 目录探测 → 官方日志 → 确定性派生），旧 `.staging.preload.*` 会被自动迁入官方 `preload`。
- Payload 状态：`%LOCALAPPDATA%\cn.msk-network.endprotocol\game_state\{channel}.json`。
- 普通下载临时文件为 `{dest}.download`；应用阶段临时文件为 `{dest}.hgtmp`。
- 本服务不读写 `app_config.json`；前端设置保存在 `launcher_install_path`、`launcher_channel`、`launcher_verify_threads`、`launcher_download_threads`（默认 8）、`launcher_download_resume`（默认 true）等 localStorage 键中。

### 进度事件
- 服务内渠道切换发出 `launcher://switch-progress`（`SwitchProgress`）和 `launcher://progress`（`ActiveOperation`）。
- 安装、校验、预下载通过回调由 command 发出 `launcher-progress`（`DownloadProgress`）；前端监听封装在 `src/utils/launcherService.ts`。

### 关联 launcher commands
- 调用本服务：`launcher_check_status`、`launcher_install_or_update`、`launcher_verify_and_repair`、`launcher_get_remote_version`、`launcher_preload_download`、`launcher_install_preload`、`launcher_get_payload_state`、`launcher_get_banners`、`launcher_get_announcements`、`launcher_get_notice_content`、`launcher_get_game_bulletins`、`launcher_get_game_bulletin_detail`、`launcher_get_background_image`、`launcher_scan_install_dir`、`launcher_switch_channel`。
- 直接使用模块级下载/切换控制函数：`launcher_cancel_download`、`launcher_has_download_cache`、`launcher_reset_download_cancel`、`launcher_cancel_switch`、`launcher_cancel_all`。
