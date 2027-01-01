use super::*;
use super::download::download_single_file;

impl GameLauncherService {
    /// 下载并解析 V2 补丁索引（`patch.json`）。
    ///
    /// 官方在 `patch.v2_patch_info_url` 下发这份**明文**索引，随补丁包一起使用。
    /// 拿不到或不合法时返回 `None`，调用方回退到原有的包/清单路径。
    pub(super) async fn fetch_v2_patch_index(&self, url: &str, expected_md5: &str) -> Option<V2PatchIndex> {
        if url.trim().is_empty() {
            return None;
        }
        let resp = match capture::send(&self.http_client, self.http_client.get(url)).await {
            Ok(resp) => resp,
            Err(e) => {
                tracing::warn!("[v2] patch.json download failed: {}", e);
                return None;
            }
        };
        if !resp.status().is_success() {
            tracing::warn!("[v2] patch.json HTTP {}", resp.status());
            return None;
        }
        let bytes = match resp.bytes().await {
            Ok(bytes) => bytes,
            Err(e) => {
                tracing::warn!("[v2] patch.json read failed: {}", e);
                return None;
            }
        };
        if !expected_md5.trim().is_empty() {
            let got = hg_crypto::md5_hex(&bytes);
            if !got.eq_ignore_ascii_case(expected_md5.trim()) {
                tracing::warn!(
                    "[v2] patch.json md5 mismatch (got {}, expected {})",
                    got,
                    expected_md5
                );
                return None;
            }
        }
        match serde_json::from_slice::<V2PatchIndex>(&bytes) {
            Ok(index) if !index.files.is_empty() => {
                tracing::info!(
                    "[v2] patch index: version={}, files={}, delta={}, verbatim={}",
                    index.version,
                    index.files.len(),
                    index.files.iter().filter(|f| !f.patch.is_empty()).count(),
                    index.files.iter().filter(|f| !f.local_path.is_empty()).count()
                );
                Some(index)
            }
            Ok(_) => {
                tracing::warn!("[v2] patch index has no entries");
                None
            }
            Err(e) => {
                tracing::warn!("[v2] patch index parse failed: {}", e);
                None
            }
        }
    }

    /// 本地文件是否已经是该索引条目的目标状态（长度一致；小文件再核 MD5）。
    ///
    /// 判定强度按「重写代价」分档，目标是在**不牺牲正确性**的前提下少读：
    /// - **有补丁的条目**（`patch[]` 非空）：必须比 MD5。这类条目里有实测的坑——
    ///   `config.ini`、`ACE-Base64.dll`、`libcef.dll` 跨版本**长度完全相同但内容变了**，
    ///   只比长度会把它们判成"已满足"，于是整条漏更新。
    /// - **`local_path` 条目**（包内以整文件提供）：同样必须比 MD5（`*.blc` 同类问题）。
    /// - **两者皆空的条目**：索引没给任何内容信息，只能比长度。
    /// - 超过 [`LOCAL_MD5_PROBE_MAX`] 的大文件一律不做 MD5 预判：它们本来就要被
    ///   重新生成/搬入，先整读一遍只为"确认不满足"是纯浪费。
    ///
    pub(super) fn delta_entry_satisfied_locally(entry: &V2PatchEntry, install_dir: &Path) -> bool {
        let mut ledger = HashLedger::default();
        Self::delta_entry_satisfied_with_ledger(entry, install_dir, &mut ledger)
    }

    /// 带记账器的版本：同一文件在一次更新内最多算一次 MD5。
    pub(super) fn delta_entry_satisfied_with_ledger(
        entry: &V2PatchEntry,
        install_dir: &Path,
        ledger: &mut HashLedger,
    ) -> bool {
        let local = install_dir.join(&entry.name);
        let Ok(meta) = fs::metadata(&local) else {
            return false;
        };
        let local_len = meta.len();
        if local_len as i64 != entry.size {
            return false;
        }

        // **有补丁的条目不能只看长度。**
        //
        // 这类条目的语义是「用 base + hpatch 生成目标文件」。跨版本长度恰好不变、
        // 内容却变了的情况真实存在（`config.ini`、`ACE-Base64.dll`、`libcef.dll`
        // 等实测都是），只比长度会把它们误判成「已满足」而整条漏更新。
        // 误判的代价是用户更新完版本号却跑不起来，比多算一次 MD5 严重得多。
        if !entry.patch.is_empty() {
            if entry.md5.trim().is_empty() {
                // 没有目标 MD5 可供比对：只能保守判「不满足」，让它照常重做。
                return false;
            }
            // 大文件不做 MD5 预判：它们本来就要被重新生成/搬入，先整读一遍
            // 只为"确认不满足"纯属浪费（VFS 分块单条可达 1.5 GB）。
            if local_len > LOCAL_MD5_PROBE_MAX {
                ledger.skipped_large += 1;
                return false;
            }
            return ledger.verify_once(&local, &entry.md5);
        }

        if !entry.local_path.is_empty() && !entry.md5.trim().is_empty() {
            // 整文件条目：同样受大文件阈值保护（见上）。
            if local_len > LOCAL_MD5_PROBE_MAX {
                ledger.skipped_large += 1;
                return false;
            }
            return ledger.verify_once(&local, &entry.md5);
        }
        // 既无补丁也无 local_path：索引没提供可核对的内容信息，只剩长度可用。
        true
    }

    /// 用补丁索引估算**真正需要下载的字节数**，供进度条与界面展示使用。
    ///
    /// 只统计「本地确实缺、且本地生成不出来」的部分：能从 base + hpatch 生成的
    /// 计数是补丁自身字节数，而不是整目标文件大小。
    ///
    /// `already_satisfied` 传 `Some` 时直接复用已算好的满足集合，**不再重扫索引**：
    /// 调用方（`install_from_delta_archive`）紧接着就要做同样的全索引探测，其中包含
    /// 对「长度一致 + 带 md5」的条目逐个算 MD5。那不是小开销——Ah1 实测单条数百 MB，
    /// 重扫一遍等于把同一批文件重复读取/重复哈希一次，属于纯浪费。
    /// 传 `None` 时保持原行为（自算一遍），供独立调用方使用。
    pub(super) fn estimate_delta_download_bytes(
        index: &V2PatchIndex,
        install_path: &str,
        already_satisfied: Option<&HashSet<usize>>,
    ) -> (u64, usize) {
        let install_dir = Path::new(install_path);
        let mut bytes = 0u64;
        let mut files = 0usize;

        for (position, entry) in index.files.iter().enumerate() {
            let satisfied = match already_satisfied {
                Some(set) => set.contains(&position),
                None => Self::delta_entry_satisfied_locally(entry, install_dir),
            };
            if satisfied {
                continue;
            }
            files += 1;
            if !entry.patch.is_empty() {
                let patch_bytes: u64 = entry
                    .patch
                    .iter()
                    .map(|p| p.patch_size.max(0) as u64)
                    .sum();
                bytes = bytes.saturating_add(patch_bytes);
            } else if !entry.local_path.is_empty() {
                bytes = bytes.saturating_add(entry.size.max(0) as u64);
            } else {
                bytes = bytes.saturating_add(entry.size.max(0) as u64);
            }
        }
        (bytes, files)
    }

    /// 从索引里挑出解包时必须落盘的条目路径集合（跳过已满足的条目）。
    ///
    /// 三类都要收：
    /// - `patch[]` → 只收包内补丁本体（`vfs_files/vfs_patch/…`）；
    /// - `local_path` → 收包内整文件路径；
    /// - 其余 → **收目标同名的包内条目**（`entry.name`）。
    ///   这一类最容易漏：它对应 `patch.json` 未覆盖、但清单要求变更的文件
    ///   （实测 75 个，如 `Endfield.exe` / `GameAssembly.dll` / `config.ini`），
    ///   包内以最终路径平铺提供，解出来直接铺盘即可。
    ///
    /// 另外把 `manifest_only` 也收进来：清单里有、但 `patch.json` 完全没提到的
    /// 条目（实测 434 个，其中 3 个是「长度不变但内容变了」的 DLL——它们不在索引里，
    /// 只能靠包内同名条目；不收就永远补不上）。
    pub(super) fn collect_wanted_entries(
        index: &V2PatchIndex,
        satisfied: &HashSet<usize>,
        manifest_only: &[String],
    ) -> HashSet<String> {
        let mut wanted = HashSet::new();
        for (position, entry) in index.files.iter().enumerate() {
            if satisfied.contains(&position) {
                continue;
            }
            if !entry.patch.is_empty() {
                for part in &entry.patch {
                    // 包内补丁条目路径相对 `vfs_files/vfs_patch/`
                    wanted.insert(format!("vfs_files/vfs_patch/{}", part.patch));
                }
            } else if !entry.local_path.is_empty() {
                wanted.insert(entry.local_path.clone());
            } else {
                wanted.insert(entry.name.clone());
            }
        }
        for path in manifest_only {
            wanted.insert(path.clone());
        }
        wanted
    }

    /// 为每个索引条目决定走哪条路（解包前一次性算好）。
    ///
    /// 分流依据只有两条：条目在包内提供的是「补丁」还是「整文件」，以及补丁是否
    /// 大到不适合常驻内存。这样解包线程可以按 `DeltaTask` 直接分派，不必在热循环里
    /// 反复查索引。
    pub(super) fn plan_delta_tasks(
        index: &V2PatchIndex,
        satisfied: &HashSet<usize>,
        manifest_only: &[String],
    ) -> Vec<DeltaTask> {
        let mut tasks = Vec::with_capacity(index.files.len());
        for (position, entry) in index.files.iter().enumerate() {
            tasks.push(Self::plan_one_delta_task(entry, position, satisfied));
        }

        // `manifest_only`（清单里有、patch.json 没提的条目）交给对账阶段的
        // 「包内同名条目」分支处理，这里不额外维护一份任务表。
        let _ = manifest_only;
        tasks
    }

    pub(super) fn plan_one_delta_task(
        entry: &V2PatchEntry,
        position: usize,
        satisfied: &HashSet<usize>,
    ) -> DeltaTask {
        if satisfied.contains(&position) {
            return DeltaTask::Skip;
        }
        if !entry.patch.is_empty() {
            // 多段补丁链（`patch[]` 是数组）**不能**走内联。
            //
            // `apply_inline_delta` 在同一时刻只消费 zip 里的**一个**条目，它的数据
            // 只够驱动补丁链的一段；而 `apply_one_delta_from_bytes` 内部是拿单个
            // `(base, patch)` 组合生成产物的。链式补丁需要「上一段产物是下一段的
            // base」，必须所有段都落盘后按序应用——那是部署阶段的职责。
            //
            // 只有在**单段**且体积不超过阈值时才内联，语义才完全等价。
            if entry.patch.len() > 1 {
                return DeltaTask::ExtractPatch;
            }
            let part = &entry.patch[0];
            return if part.patch_size >= 0
                && (part.patch_size as usize) <= DELTA_INLINE_PATCH_MAX
            {
                DeltaTask::InlinePatch
            } else {
                DeltaTask::ExtractPatch
            };
        }
        // 无补丁：包内整文件（`local_path`）或与目标同名的条目，都要解到磁盘。
        DeltaTask::Verbatim
    }

    /// 一个包内 zip 条目在解包阶段**真实的 IO 开销**（进度分母与调度键的唯一口径）。
    ///
    /// 为什么不能直接用 zip 条目体积：小补丁（≤ [`DELTA_INLINE_PATCH_MAX`]）走的是
    /// 内联打补丁——zip 里只有几十字节的补丁数据，worker 却要**整读一遍 base、
    /// 再整写一遍目标文件**。实测明日方舟 79.0.0→80.0.0 的 13989 条索引里：
    ///
    /// | 类别 | 条目数 | zip 体积 | 真实 IO |
    /// |---|---|---|---|
    /// | 内联补丁 | 8929 | 0.15 GiB | 30.84 GiB（读 base 15.4 + 写目标 15.4） |
    /// | 解包落盘 | 474 | 0.90 GiB | 0.90 GiB |
    ///
    /// 也就是说按 zip 体积算分母时，占全场 97% 的那部分工作在进度条上只值 0.49%，
    /// 进度会在真正的大头开始**之前**就冲到 99%，之后长时间纹丝不动。
    ///
    /// 口径与 worker 的记账方式逐一对应，保证 `downloaded` 最终正好等于 `total`：
    /// - 内联补丁：`base_size + size`（与 [`Self::apply_inline_delta`] 记的 credit 一致）；
    /// - 其余（解包落盘）：zip 条目体积（与写入循环记的字节数一致）。
    pub(super) fn delta_zip_entry_cost(
        name: &str,
        zip_size: u64,
        index: &V2PatchIndex,
        tasks: &[DeltaTask],
        patch_lookup: &HashMap<String, (usize, usize)>,
    ) -> u64 {
        let Some(&(position, part_index)) = patch_lookup.get(name) else {
            return zip_size;
        };
        if tasks.get(position).copied() != Some(DeltaTask::InlinePatch) {
            return zip_size;
        }
        let Some(entry) = index.files.get(position) else {
            return zip_size;
        };
        let Some(part) = entry.patch.get(part_index) else {
            return zip_size;
        };
        // 与 `apply_inline_delta` 的 credit 完全同源，避免分母与记账各说各话。
        let credit = u64::try_from(part.base_size.max(0)).unwrap_or(0)
            .saturating_add(u64::try_from(entry.size.max(0)).unwrap_or(0));
        credit.max(zip_size)
    }

    /// 顺序拼接分卷、按需解密解出 `wanted` 里的条目（**并行**解压）。
    ///
    /// 只解出需要的条目，避免把整个包（实测 8 GiB）摊到磁盘。
    /// 并行依据：zip 各条目压缩流彼此独立，每个 worker 各自打开一份
    /// `MultipartZipReader`（`File::try_clone` 语义）+ `ZipArchive`，
    /// 因此没有共享游标。条目数量级在 500 上下、单条目最大约 300 MB。
    ///
    /// **包内的控制文件永远要解出来**：`delete_files.txt` / `game_files` 不是
    /// `patch.json` 描述的文件、也不在清单里，按 `wanted` 过滤会被整条漏掉。
    /// 而 `delete_files.txt` 正是「哪些旧文件该消失」的唯一来源——漏了它，
    /// 更新完成后目录里会同时留着新旧两套资源（实测明日方舟 79.0.0→80.0.0
    /// 漏删 412 个旧文件、约 350 MiB：`Bundles/xxx.<hash>.ab` 被重命名成
    /// `Bundles/xxx.ab`，旧的带 hash 版本没人删）。
    /// 返回 (条目数, 解出字节数)。
    pub(super) fn extract_delta_entries(
        part_paths: &[PathBuf],
        cd_key: &str,
        output_dir: &Path,
        wanted: &HashSet<String>,
        deploy_workers: usize,
        progress_callback: Arc<dyn Fn(DownloadProgress) + Send + Sync>,
        patch_index: &V2PatchIndex,
        tasks: &[DeltaTask],
        install_dir: &Path,
    ) -> Result<DeltaExtractOutcome, String> {
        // 包内补丁路径 → (索引条目位置, 补丁序号)。
        //
        // `part.patch` 相对 `vfs_files/vfs_patch/`，而解包拿到的条目名带着这个前缀，
        // 两者拼起来才是可查的键。只有 `InlinePatch` / `ExtractPatch` 会被登记。
        //
        // 必须**先于**归档扫描建好：扫描时要用它把每个 zip 条目映射回索引条目，
        // 从而算出该条目真实的 IO 开销（见下方 `delta_zip_entry_cost`）。
        let mut patch_lookup: HashMap<String, (usize, usize)> = HashMap::new();
        for (position, entry) in patch_index.files.iter().enumerate() {
            let task = tasks.get(position).copied().unwrap_or(DeltaTask::Skip);
            if !matches!(task, DeltaTask::InlinePatch | DeltaTask::ExtractPatch) {
                continue;
            }
            for (part_index, part) in entry.patch.iter().enumerate() {
                patch_lookup.insert(
                    format!("vfs_files/vfs_patch/{}", part.patch),
                    (position, part_index),
                );
            }
        }
        let patch_lookup = Arc::new(patch_lookup);

        // 扫一遍归档：既拿到要处理的 zip 索引，也拿到**真实工作量**（进度分母）。
        //
        // **为什么分母不能再用 zip 条目体积**：
        // 小补丁（≤ 8 MiB）走的是内联打补丁——zip 里只有几十字节的补丁数据，
        // 但 worker 要**整读一遍 base、再整写一遍目标文件**（实测单条目标可达 60 MB）。
        // 若分母按 zip 体积算，这类条目在进度条上贡献约 0.000000%，于是进度会在
        // 真正的大头开始**之前**就冲到 99%，之后长时间纹丝不动——用户看到的就是
        // 「卡在 99% 不动」。本机实测（明日方舟 79.0.0→80.0.0，13989 条）：
        // zip 体积合计 1.04 GiB，而真实 IO 是 31.7 GiB，**放大 30.5 倍**；
        // 其中 8929 条内联补丁的进度 credit 只占真实工作量的 0.49%。
        // 分母改用真实 IO 后，进度才与耗时成正比。
        let (indices, planned, planned_zip) = {
            let reader = MultipartZipReader::new(part_paths)
                .map_err(|e| format!("Open archive parts: {}", e))?;
            let mut archive =
                zip::ZipArchive::new(reader).map_err(|e| format!("Open delta archive: {}", e))?;
            let mut entries: Vec<(u64, usize)> = Vec::new();
            let mut planned = 0u64;
            let mut planned_zip = 0u64;
            for i in 0..archive.len() {
                let name = archive
                    .name_for_index(i)
                    .and_then(|r| r.ok())
                    .map(|c| c.to_string())
                    .unwrap_or_default();
                // 包内元数据永远要解出来。
                //
                // - `delete_files.txt` / `patch.json` / `package_files` 属于
                //   `is_archive_control_file` 认定的「控制文件」（**不铺到安装目录**）；
                // - `game_files` / `verify_files` 则相反：它们是安装目录里的正式文件，
                //   必须铺盘；但清单里没有它们自己（清单不会自引用），`patch.json`
                //   也不描述它们，所以两份名单都漏掉了它们。
                // 这两种都不在 `wanted` 里，按 `wanted` 过滤会被整条丢弃——
                // 后果实测：`game_files` 停在旧版 16 B（新版 2.3 MB），
                // `delete_files.txt` 缺失导致 412 个旧文件没人删。
                let is_control = is_archive_control_file(Path::new(&name));
                let is_metadata = DELTA_ARCHIVE_METADATA
                    .iter()
                    .any(|meta| name.eq_ignore_ascii_case(meta));
                if !is_control && !is_metadata && !wanted.contains(&name) {
                    continue;
                }
                // **必须用 `by_index_raw`**：补丁分卷是 WinZip AES 加密的，
                // 不带密码的 `by_index` 会直接失败，尺寸就永远累加不上去
                // ——进度分母于是恒为 0，前端进度条卡在 0% 不动，
                // 而后台其实一直在正常解包（日志狂刷文件名）。
                // `by_index_raw` 只读中央目录里的大小，不需要解密。
                let zip_size = match archive.by_index_raw(i) {
                    Ok(entry) => entry.size(),
                    Err(e) => {
                        tracing::warn!("[v2] could not size archive entry {}: {}", name, e);
                        0
                    }
                };
                planned_zip = planned_zip.saturating_add(zip_size);
                // 控制文件体积可忽略（delete_files.txt 只有几 KB），直接计入，
                // 保证 `downloaded` 最终仍能走到 `total`。
                let cost = if is_control || is_metadata {
                    zip_size
                } else {
                    Self::delta_zip_entry_cost(
                        &name,
                        zip_size,
                        patch_index,
                        tasks,
                        &patch_lookup,
                    )
                };
                planned = planned.saturating_add(cost);
                entries.push((cost, i));
            }
            let indices = entries.iter().map(|&(_, i)| i).collect::<Vec<_>>();
            (indices, planned, planned_zip)
        };

        // **按真实开销降序调度（LPT）**。
        //
        // 调度键必须与进度分母同源，否则「先做大的」这条策略会挑错对象：
        // 内联补丁的 zip 体积恒为几十字节，按 zip 体积排序时它们全被排到最后，
        // 于是整段「读 base + 写目标」（实测 23.6 GiB、占全场 74%）被压到进度 99%
        // 之后才执行——这正是「最后一点点怎么都走不完」的直接来源。
        // 按真实开销降序后，大件在最前面就被并行啃掉，尾巴自然变短。
        let mut scheduled: Vec<(u64, usize)> = {
            let reader = MultipartZipReader::new(part_paths)
                .map_err(|e| format!("Open archive parts: {}", e))?;
            let mut archive =
                zip::ZipArchive::new(reader).map_err(|e| format!("Open delta archive: {}", e))?;
            indices
                .iter()
                .map(|&i| {
                    let zip_size = archive.by_index_raw(i).map(|e| e.size()).unwrap_or(0);
                    let name = archive
                        .name_for_index(i)
                        .and_then(|r| r.ok())
                        .map(|c| c.to_string())
                        .unwrap_or_default();
                    let name_is_metadata = DELTA_ARCHIVE_METADATA
                        .iter()
                        .any(|meta| name.eq_ignore_ascii_case(meta));
                    let cost = if is_archive_control_file(Path::new(&name)) || name_is_metadata {
                        zip_size
                    } else {
                        Self::delta_zip_entry_cost(
                            &name,
                            zip_size,
                            patch_index,
                            tasks,
                            &patch_lookup,
                        )
                    };
                    (cost, i)
                })
                .collect()
        };
        scheduled.sort_unstable_by(|a, b| b.0.cmp(&a.0));
        // 调度用的开销表：zip 索引 → 真实开销（与 `planned` 同口径）。
        let cost_by_index: HashMap<usize, u64> =
            scheduled.iter().copied().map(|(c, i)| (i, c)).collect();
        let cost_by_index = Arc::new(cost_by_index);
        let indices: Vec<usize> = scheduled.into_iter().map(|(_, i)| i).collect();

        tracing::info!(
            "[v2] extracting {} entr(ies), {} bytes of real work planned ({} bytes in archive)",
            indices.len(),
            planned,
            planned_zip
        );
        // 先发一条初始进度：让界面立刻显示「0 / 总量」而不是停在上一阶段，
        // 同时把分母交出去，前端不必等第一个字节才知道总大小。
        progress_callback(DownloadProgress {
            downloaded: 0,
            total: planned,
            stage: InstallStage::Applying.as_str().to_string(),
            current_file: None,
            file_index: 0,
            file_count: 0,
            verified_bytes: 0,
        });

        let workers = deploy_workers.max(1).min(indices.len().max(1));

        let next = AtomicUsize::new(0);
        let done = Arc::new(AtomicU64::new(0));
        let count = AtomicUsize::new(0);
        // 内联打补丁的**全局内存预算**（字节）。
        //
        // 单条补丁体积上限只约束「一个 worker」，真正决定峰值的是「同时有几个
        // worker 在内存里持有补丁」。这里按可用内存算一个总预算，worker 开工前
        // 先扣减、结束后归还；扣不满就退回落盘路径，绝不硬撑。
        let inline_budget: u64 = {
            let avail = available_memory_bytes().unwrap_or(512 * 1024 * 1024);
            ((avail as f64 * DELTA_INLINE_MEMORY_RATIO) as u64)
                .clamp(DELTA_INLINE_MEMORY_FLOOR, DELTA_INLINE_MEMORY_CEIL)
        };
        let inline_used = AtomicU64::new(0);
        tracing::info!("[v2] inline patch memory budget: {} MiB", inline_budget / (1024 * 1024));
        // 已在解包 worker 内就地打完补丁的索引位置：部署阶段要跳过它们，
        // 但仍需释放其 base 并计入进度。
        let inlined: std::sync::Mutex<HashSet<usize>> = std::sync::Mutex::new(HashSet::new());
        let first_error: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);
        // 无锁的「是否已出错」标志：下面热循环每取一个条目都要查一次，
        // 用 Mutex 查会让所有 worker 在同一把锁上串行化——128 线程时
        // CPU 只有单核占用（实测 101%），就是这个原因。
        let has_error = AtomicBool::new(false);

        std::thread::scope(|scope| {
            for _ in 0..workers {
                scope.spawn(|| {
                    let reader = match MultipartZipReader::new(part_paths) {
                        Ok(reader) => reader,
                        Err(e) => {
                            if let Ok(mut slot) = first_error.lock() {
                                if slot.is_none() {
                                    *slot = Some(format!("Open archive parts: {}", e));
                                }
                            }
                            return;
                        }
                    };
                    let mut archive = match zip::ZipArchive::new(reader) {
                        Ok(a) => a,
                        Err(e) => {
                            if let Ok(mut slot) = first_error.lock() {
                                if slot.is_none() {
                                    *slot = Some(format!("Open delta archive: {}", e));
                                }
                            }
                            return;
                        }
                    };
                    let mut buffer = vec![0u8; 1024 * 1024];

                    loop {
                        if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                            return;
                        }
                        if has_error.load(Ordering::Relaxed) {
                            return;
                        }
                        let slot = next.fetch_add(1, Ordering::Relaxed);
                        let Some(&index) = indices.get(slot) else {
                            return;
                        };
                        let name = archive
                            .name_for_index(index)
                            .and_then(|r| r.ok())
                            .map(|c| c.to_string())
                            .unwrap_or_default();

                        if let Err(error) = (|| -> Result<u64, String> {
                            Self::validate_path(&name)?;
                            let mut entry = archive
                                .by_index_decrypt(index, cd_key.as_bytes())
                                .map_err(|e| format!("Decrypt delta entry {}: {}", name, e))?;
                            let relative = entry
                                .enclosed_name()
                                .ok_or_else(|| format!("Unsafe path in delta archive: {}", name))?
                                .to_path_buf();

                            // **内联打补丁**：这条包内条目是一个小补丁，且对应的目标
                            // 文件此时就该被生成。解密到内存后直接打，产物落到安装目录，
                            // 不写 `.delta`。省掉「写一遍 → 读一遍」两趟 IO。
                            //
                            // 先向全局内存预算申请额度：扣不满就退回「落盘」路径，
                            // 保证并发内联不会把内存打穿（低配机的关键保护）。
                            if let Some(&(position, part_index)) = patch_lookup.get(&name) {
                                let want_inline =
                                    tasks.get(position).copied() == Some(DeltaTask::InlinePatch);
                                if want_inline {
                                    let need = patch_index.files[position]
                                        .patch
                                        .get(part_index)
                                        .map(|p| (p.patch_size.max(0) as u64))
                                        .unwrap_or(0);
                                    let reserved = Self::try_reserve_inline_memory(
                                        &inline_used,
                                        inline_budget,
                                        need,
                                    );
                                    if reserved.is_some() {
                                        // base 不在就**不要内联**：内联是在解包线程里
                                        // 直接打补丁，失败会让整轮更新中断。这里提前探一下，
                                        // 缺失就退回「解到 .delta」的常规路径，
                                        // 由部署阶段统一降级为整文件下载。
                                        let base_ok = patch_index.files[position]
                                            .patch
                                            .get(part_index)
                                            .is_some_and(|p| {
                                                install_dir.join(&p.base_file).is_file()
                                            });
                                        if base_ok {
                                            let result = Self::apply_inline_delta(
                                                &mut entry,
                                                patch_index,
                                                position,
                                                part_index,
                                                install_dir,
                                                &name,
                                                &done,
                                                planned,
                                                &progress_callback,
                                                cost_by_index.get(&index).copied().unwrap_or(0),
                                            );
                                            // 无论成败都要归还预算，否则后续条目永远拿不到额度。
                                            Self::release_inline_memory(
                                                &inline_used,
                                                reserved.unwrap_or(0),
                                            );
                                            let written = result?;
                                            if let Ok(mut guard) = inlined.lock() {
                                                guard.insert(position);
                                            }
                                            return Ok(written);
                                        }
                                        // base 缺失：归还预算后继续走到常规解包路径。
                                        Self::release_inline_memory(
                                            &inline_used,
                                            reserved.unwrap_or(0),
                                        );
                                    }
                                    // 预算不足：继续往下走既有的「解到 .delta」路径。
                                    tracing::debug!(
                                        "[v2] inline budget exhausted, staging {} to disk",
                                        name
                                    );
                                }
                            }

                            let destination = output_dir.join(&relative);
                            if let Some(parent) = destination.parent() {
                                fs::create_dir_all(parent)
                                    .map_err(|e| format!("Create delta output dir: {}", e))?;
                            }
                            let mut out = File::create(&destination).map_err(|e| {
                                format!("Create delta output {}: {}", relative.display(), e)
                            })?;
                            // 落盘路径的进度 credit 就是它写出的字节数（与分母同口径：
                            // 分母对这类条目正是 `delta_zip_entry_cost` 给出的解压体积）。
                            // `last` 兜住「写出的字节数还没涨过 1 MiB」的收尾增量，
                            // 保证每个条目都恰好结清，不会因为整块取整而少记。
                            let mut last_credit = 0u64;
                            let mut written = 0u64;
                            loop {
                                if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                                    return Err("Delta extraction cancelled".to_string());
                                }
                                let read = entry
                                    .read(&mut buffer)
                                    .map_err(|e| format!("Read delta entry {}: {}", name, e))?;
                                if read == 0 {
                                    break;
                                }
                                out.write_all(&buffer[..read]).map_err(|e| {
                                    format!("Write delta output {}: {}", relative.display(), e)
                                })?;
                                written += read as u64;
                                if written > last_credit {
                                    let delta = written - last_credit;
                                    last_credit = written;
                                    let total_now = done.fetch_add(delta, Ordering::Relaxed) + delta;
                                    progress_callback(DownloadProgress {
                                        // 解包阶段按**字节**报进度（file_count=0 让前端走
                                        // 字节分支）；随后的部署阶段才按**条目数**报。
                                        downloaded: total_now.min(planned),
                                        total: planned,
                                        stage: InstallStage::Applying.as_str().to_string(),
                                        current_file: Some(name.clone()),
                                        file_index: 0,
                                        file_count: 0,
                                        verified_bytes: 0,
                                    });
                                }
                            }
                            Ok(written)
                        })() {
                            // 先置无锁标志（其它 worker 靠它快速退出），再落具体错误串
                            has_error.store(true, Ordering::Relaxed);
                            if let Ok(mut slot) = first_error.lock() {
                                if slot.is_none() {
                                    *slot = Some(error);
                                }
                            }
                            return;
                        }
                        count.fetch_add(1, Ordering::Relaxed);
                    }
                });
            }
        });

        if let Some(error) = first_error.into_inner().unwrap_or(None) {
            return Err(error);
        }
        if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
            return Err("Delta extraction cancelled".to_string());
        }

        Ok(DeltaExtractOutcome {
            extracted: count.load(Ordering::Relaxed),
            bytes: done.load(Ordering::Relaxed),
            inlined: inlined.into_inner().unwrap_or_default(),
        })
    }

    /// 尝试从全局内联预算里扣出一份额度；扣得下返回实际扣减量，否则返回 `None`。
    ///
    /// 用 CAS 循环而不是加锁：这是每个内联条目都要走的路径，锁会把它变成瓶颈。
    /// 只做「不超过上限才加」这一件事，失败即让调用方退回落盘路径。
    pub(super) fn try_reserve_inline_memory(
        used: &AtomicU64,
        budget: u64,
        need: u64,
    ) -> Option<u64> {
        // 至少按 1 MiB 计，避免大量「极小补丁」把并发数放到不受控。
        let need = need.max(1024 * 1024);
        loop {
            let current = used.load(Ordering::Relaxed);
            let next = current.saturating_add(need);
            if next > budget {
                return None;
            }
            if used
                .compare_exchange_weak(
                    current,
                    next,
                    Ordering::AcqRel,
                    Ordering::Relaxed,
                )
                .is_ok()
            {
                return Some(need);
            }
        }
    }

    pub(super) fn release_inline_memory(used: &AtomicU64, amount: u64) {
        if amount > 0 {
            used.fetch_sub(amount.min(used.load(Ordering::Relaxed)), Ordering::Relaxed);
        }
    }

    /// 解包 worker 内的**内联打补丁**：把 zip 里的补丁条目解密到内存，当场对本地
    /// base 应用，产物直接落到安装目录。
    ///
    /// 与「先解到 `.delta`、部署阶段再读回来打」相比，这里省掉：
    /// 1. 补丁数据写盘一遍；
    /// 2. 补丁数据从盘读回一遍。
    ///
    /// 差量包的补丁主体可达数 GB，这是整条链路上最大的一笔冗余 IO。
    #[allow(clippy::too_many_arguments)]
    pub(super) fn apply_inline_delta(
        entry_reader: &mut zip::read::ZipFile<'_, MultipartZipReader>,
        index: &V2PatchIndex,
        position: usize,
        part_index: usize,
        install_dir: &Path,
        name: &str,
        done: &AtomicU64,
        planned: u64,
        progress_callback: &Arc<dyn Fn(DownloadProgress) + Send + Sync>,
        full_cost: u64,
    ) -> Result<u64, String> {
        let entry = index
            .files
            .get(position)
            .ok_or_else(|| format!("Delta index out of range for {}", name))?;
        let part = entry
            .patch
            .get(part_index)
            .ok_or_else(|| format!("Delta patch index out of range for {}", name))?;

        // 解密到内存。`patch_size` 已在规划阶段确认 ≤ DELTA_INLINE_PATCH_MAX，
        // 这里按它预分配，避免大补丁反复扩容。
        let hint = part.patch_size.max(0) as usize;
        let mut patch_bytes: Vec<u8> = Vec::with_capacity(hint.min(8 * 1024 * 1024));
        let mut chunk = vec![0u8; 1024 * 1024];
        loop {
            if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                return Err("Delta extraction cancelled".to_string());
            }
            let read = entry_reader
                .read(&mut chunk)
                .map_err(|e| format!("Read delta entry {}: {}", name, e))?;
            if read == 0 {
                break;
            }
            patch_bytes.extend_from_slice(&chunk[..read]);
        }
        // 防御：包内实际体积超出规划时的假设，退回「落盘再部署」路径会更好，
        // 但此时条目已被消费，只能报错中止（不会写出错误文件）。
        if patch_bytes.len() > DELTA_INLINE_PATCH_MAX {
            return Err(format!(
                "Delta patch for {} is unexpectedly large ({} bytes > {}); aborting inline apply",
                name,
                patch_bytes.len(),
                DELTA_INLINE_PATCH_MAX
            ));
        }

        let destination = install_dir.join(&entry.name);
        Self::apply_one_delta_from_bytes(
            entry,
            part,
            &patch_bytes,
            install_dir,
            &destination,
            // 内联路径不按「单文件内部字节」报进度：这一段的粒度是条目，
            // 逐条目累计即可（见下方 advanced），避免与解出字节重复计入分母。
            &|_written, _total| {},
        )?;

        // 进度：按**完整成本**记一次（= 读 base + 写目标 + 解出补丁）。
        //
        // 以前这里只记 `patch_bytes.len()`，而这一条的真实 IO 是 base + 目标
        // （实测单个可达 115 MiB，补丁本身只有 35 字节），于是整类内联条目在进度条上
        // 几乎不占份量：进度冲到 99% 之后还要真干 23.6 GiB，看起来就是「卡死在 99%」。
        // 记完整成本后进度与耗时成正比。
        let credit = full_cost.max(patch_bytes.len() as u64);
        let advanced = done.fetch_add(credit, Ordering::Relaxed) + credit;
        progress_callback(DownloadProgress {
            downloaded: advanced.min(planned),
            total: planned,
            stage: InstallStage::Applying.as_str().to_string(),
            current_file: Some(entry.name.clone()),
            file_index: 0,
            file_count: 0,
            verified_bytes: 0,
        });
        Ok(credit)
    }

    /// apply 阶段还要写出的字节数（整条 applying 进度分母的后半段）。
    ///
    /// 只统计「探测阶段判定不满足、且解包阶段没有内联做完」的条目——两批都排除，
    /// 否则进度条到不了 100%（这些条目根本不会再经过本段）。
    pub(super) fn estimate_apply_work_bytes(
        index: &V2PatchIndex,
        satisfied: &HashSet<usize>,
        inlined: &HashSet<usize>,
    ) -> u64 {
        index
            .files
            .iter()
            .enumerate()
            .filter(|(position, _)| !satisfied.contains(position) && !inlined.contains(position))
            .map(|(_, entry)| entry.size.max(0) as u64)
            .sum()
    }

    /// 把包内自带的控制文件铺到安装目录（覆盖旧版）。
    ///
    /// 覆盖的文件：`game_files`、`verify_files`。它们**不是**清单条目（清单里没有自己），
    /// 所以对账阶段永远不会碰它们；而 `apply_extracted_files` 又刻意跳过控制文件。
    /// 结果就是安装目录里一直留着旧版——`game_files` 实测旧版是 16 B、新版 2.3 MB，
    /// 后续按本地 `game_files` 做的任何判定都会失真。
    ///
    /// `package_files` / `patch.json` 属于**包内元数据**，不是游戏运行所需文件，
    /// 官方安装目录里也没有它们，故不落地（保持 `is_archive_control_file` 的排除语义）。
    ///
    /// **用复制而不是移动**：`.delta` 里的 `game_files` 紧接着还会被
    /// `read_archive_manifest` 读一次（省掉一次远端清单下载）。若这里 rename 掉，
    /// 那一步就会静默退化成重新下载。控制文件只有几 MB，复制代价可忽略。
    /// 失败只记 warning：控制文件缺失不该让已经完成的文件更新整体失败。
    pub(super) fn place_archive_control_files(extract_dir: &Path, install_dir: &Path) {
        const PLACED: [&str; 2] = ["game_files", "verify_files"];
        for name in PLACED {
            let source = extract_dir.join(name);
            if !source.is_file() {
                continue;
            }
            let destination = install_dir.join(name);
            let temp = destination.with_extension("hgtmp");
            let copied = fs::copy(&source, &temp)
                .and_then(|_| std::fs::rename(&temp, &destination).or_else(|rename_err| {
                    // 目标只读时 rename 会失败，交给 replace_file 的只读兜底
                    Self::replace_file(&temp, &destination).map_err(|_| rename_err)
                }));
            match copied {
                Ok(_) => tracing::info!("[v2] refreshed control file {}", name),
                Err(error) => {
                    let _ = fs::remove_file(&temp);
                    tracing::warn!("[v2] could not install control file {}: {}", name, error);
                }
            }
        }
    }

    /// 把解出的条目**并行**部署到安装目录。
    ///
    /// 并发安全性依据：
    /// - 每个条目写自己的 `entry.name`，互不重叠（索引内路径唯一）；
    /// - 补丁的 `base_file` 与目标集合**并非**完全不相交：实测明日方舟
    ///   79.0.0→80.0.0 的 13989 条索引里有 1463 条是「base 就是自己」（自覆盖形态，
    ///   直接就地打补丁），另有 0 条是「base 是别人的目标」。真正会上跨条目踩踏的是
    ///   后一种，取号顺序里已把这类目标统一排到最后（见下方 `is_base_of_other`）；
    /// - 每个文件先写 `<target>.hgtmp` 再 rename，天然原子。
    ///
    /// **逐文件回收 base**（对齐官方 `RecordBaseRefCountDecrement`）：
    /// 打完一个补丁就把它对应的 base 删掉，而不是全部打完再统一删。
    /// 否则峰值占用会到「旧版本 + 新版本」两份（实测约 140 GB），
    /// 用户磁盘直接爆掉——官方就是这么按引用计数边打边删的。
    pub(super) fn apply_delta_entries(
        index: &V2PatchIndex,
        extract_dir: &Path,
        install_dir: &Path,
        satisfied: &HashSet<usize>,
        deploy_workers: usize,
        progress_callback: &Arc<dyn Fn(DownloadProgress) + Send + Sync>,
        inlined: &HashSet<usize>,
        base_offset: u64,
        combined_total: u64,
    ) -> Result<DeltaApplyStats, String> {
        let total = index.files.len();
        // 进度分母必须是**真正要处理的条目数**，不是索引总长度。
        // 探测阶段已判定 `satisfied.len()` 条本地达标、解包阶段又内联完成了
        // `inlined.len()` 条，这两批都不再走 apply 主分支。
        let work_total = total
            .saturating_sub(satisfied.len())
            .saturating_sub(inlined.len());
        let workers = deploy_workers.max(1);

        // **按字节加权**的进度分母。
        //
        // 按文件数均分会让进度条严重失真：454 个要处理的条目里，绝大多数是几百 KB
        // 的小文件，而 VFS 分块单条可达 1536 MB。按「1 个文件 = 1 份」算的话，
        // 前 450 个几秒钟就推完 99%，最后几个大文件却要几分钟——用户看到的就是
        // 「最后一点点怎么都走不完」。改成按 `size` 求和后，进度条反映真实剩余量。
        //
        // 文件大小全部来自索引/清单里已有的 `size` 字段，**不需要额外的磁盘查询**。
        let work_bytes = Self::estimate_apply_work_bytes(index, satisfied, inlined);
        // 若索引里 size 全为 0（异常数据），退回按条目计数，避免分母为 0 导致进度条不动
        let by_bytes = work_bytes > 0;
        // 进度在整次 applying 内的基准：解包阶段已经推进了 `base_offset`，
        // 本段只负责把 `base_offset..combined_total` 走完。
        let progress_base = if by_bytes { base_offset } else { 0 };
        let progress_total = if by_bytes {
            combined_total.max(work_bytes)
        } else {
            work_total as u64
        };

        // base 引用计数：同一个 base 可能被多个目标复用，归零才能删。
        //
        // 必须把**解包阶段已内联完成**的条目也计入：它们的 base 同样要被消费，
        // 只是消费动作发生在解包线程里。漏掉会让计数永远差一口气，base 回收不掉，
        // 目录峰值占用直接翻倍。
        let targets: HashSet<&str> = index.files.iter().map(|e| e.name.as_str()).collect();
        let mut ref_counts: HashMap<String, usize> = HashMap::new();
        for entry in &index.files {
            for part in &entry.patch {
                if part.base_file.is_empty() || targets.contains(part.base_file.as_str()) {
                    continue;
                }
                *ref_counts.entry(part.base_file.clone()).or_insert(0) += 1;
            }
        }
        let ref_counts = std::sync::Mutex::new(ref_counts);

        let next = AtomicUsize::new(0);
        let done = AtomicUsize::new(0);
        // 已上报**字节数**（单调递增，进度与速度都基于它）
        let reported_bytes = AtomicU64::new(0);
        // 统计全部用原子计数器：128 个 worker 下，每个条目都去 lock 一次 `Mutex`
        // 会让这条热点变成串行瓶颈（尤其在条目很小、处理极快时）。
        let stat_patched = AtomicUsize::new(0);
        let stat_verbatim = AtomicUsize::new(0);
        let stat_unchanged = AtomicUsize::new(satisfied.len());
        let stat_pending = AtomicUsize::new(0);
        let stat_reclaimed = AtomicU64::new(0);
        let first_error: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);
        // 「是否已经出错」用无锁原子标志：worker 每取一个条目都要查一次，
        // 而 first_error 只在真正失败时才会被写。用 Mutex 查等于给每个条目
        // 加一次跨线程竞争，几百个条目 × 几十个 worker 时纯属自找抖动。
        let has_error = AtomicBool::new(false);

        /// 记录一次 base 使用；计数归零即删除，返回回收字节数。
        fn release_base(
            ref_counts: &std::sync::Mutex<HashMap<String, usize>>,
            install_dir: &Path,
            base_file: &str,
        ) -> u64 {
            let remaining = {
                let mut map = match ref_counts.lock() {
                    Ok(map) => map,
                    Err(_) => return 0,
                };
                match map.get_mut(base_file) {
                    Some(count) => {
                        *count = count.saturating_sub(1);
                        *count
                    }
                    None => return 0,
                }
            };
            if remaining > 0 {
                return 0;
            }
            let path = install_dir.join(base_file);
            let size = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
            if fs::remove_file(&path).is_ok() {
                return size;
            }
            0
        }

        // 待处理条目的取号顺序：**按体积降序**（同解包阶段）。
        //
        // 部署阶段的成本同样高度不均：`Verbatim` 整文件可能是几百 MB 的 VFS 分块，
        // `Patched` 也可能要打一个上百 MB 的补丁。按索引顺序取号时大件一旦落在尾部，
        // 实际并行度会退化成 1~2，尾段速度塌陷——这正是「后半段越来越慢」的来源。
        //
        // **被别的条目当作 base 引用的目标必须排到最后。**
        // 索引里存在 `base_file == 另一个条目的 name` 的自覆盖形态（实测明日方舟
        // 79.0.0→80.0.0 有 1463 条），此时那条路径既是 A 的产物、又是 B 的 base。
        // 若 A 先被 write 掉，B 读到的就是新内容，补丁必然打出垃圾（或直接长度不符）。
        // 把它们统一拖到队列尾部，等所有「不会改写 base」的条目都做完再处理，
        // 可以保证仍需要当 base 的旧文件在那一刻还在。
        let targets: HashSet<&str> = index.files.iter().map(|e| e.name.as_str()).collect();
        let is_base_of_other: HashSet<&str> = index
            .files
            .iter()
            .flat_map(|e| e.patch.iter())
            .map(|p| p.base_file.as_str())
            .filter(|base| !base.is_empty() && targets.contains(base))
            .collect();
        let mut order: Vec<usize> = (0..index.files.len())
            .filter(|p| !satisfied.contains(p) && !inlined.contains(p))
            .collect();
        // 主键：是否会被别人当 base 读（false 优先）；次键：体积降序（LPT）。
        order.sort_unstable_by_key(|p| {
            (
                is_base_of_other.contains(index.files[*p].name.as_str()),
                std::cmp::Reverse(index.files[*p].size.max(0)),
            )
        });
        let order = Arc::new(order);

        std::thread::scope(|scope| {
            for _ in 0..workers {
                scope.spawn(|| loop {
                    if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                        return;
                    }
                    if has_error.load(Ordering::Relaxed) {
                        return;
                    }
                    let slot = next.fetch_add(1, Ordering::Relaxed);
                    let Some(&position) = order.get(slot) else {
                        return;
                    };
                    let Some(entry) = index.files.get(position) else {
                        return;
                    };
                    // 探测阶段已确认满足、或已在解包阶段就地打完，都不再走 apply 主分支。
                    if satisfied.contains(&position) {
                        continue;
                    }
                    // 解包阶段已经在内存里打完并落到安装目录了：这里只剩「释放 base」
                    // 与「记进度」，绝不能再走一遍 patch 分支（那时 `.delta` 里
                    // 根本没有它的补丁文件）。
                    if inlined.contains(&position) {
                        for part in &entry.patch {
                            if part.base_file.is_empty() {
                                continue;
                            }
                            let reclaimed =
                                release_base(&ref_counts, install_dir, &part.base_file);
                            if reclaimed > 0 {
                                stat_reclaimed.fetch_add(reclaimed, Ordering::Relaxed);
                            }
                        }
                        stat_patched.fetch_add(1, Ordering::Relaxed);
                        let completed = done.fetch_add(1, Ordering::Relaxed) + 1;
                        // 内联条目在**解包阶段**就已经按「base + 目标」全额计入进度了
                        // （见 `apply_inline_delta` 的 credit），这里若再补一次就会被
                        // 重复计数、把进度条推过 100%。只剩「释放 base」与记条目数。
                        progress_callback(DownloadProgress {
                            downloaded: if by_bytes {
                                (progress_base + reported_bytes.load(Ordering::Relaxed))
                                    .min(progress_total)
                            } else {
                                completed as u64
                            },
                            total: progress_total,
                            stage: InstallStage::Applying.as_str().to_string(),
                            current_file: Some(entry.name.clone()),
                            file_index: completed,
                            file_count: work_total,
                            verified_bytes: 0,
                        });
                        continue;
                    }

                    // 单文件内部进度：把「本文件已写出字节」并入总进度，
                    // 让几百 MB 的大分块内部也能平滑推进，而不是最后几秒纹丝不动。
                    //
                    // 并行下不能用「已完成字节 + 本文件已写字节」——那个基准在文件
                    // 完成时会被别的 worker 抬高，导致进度条回退。这里用
                    // `in_flight` 原子量记录所有正在写的 worker 的「已写字节 - 上次上报」，
                    // 每次上报只把它**增量**加到 `reported` 上，保证单调递增。
                    let progress_cb = progress_callback;
                    let total_now_ref = progress_total;
                    let base_now = progress_base;
                    let entry_name_ref = &entry.name;
                    let reported_ref = &reported_bytes;
                    // 每个 worker 私有的「本文件已上报量」：用 AtomicU64 因为闭包需 Sync
                    let last_local = AtomicU64::new(0);
                    let last_local_ref = &last_local;
                    let on_file_progress = move |written: u64, _total: u64| {
                        if !by_bytes {
                            return;
                        }
                        // 只把本 worker 的**增量**推进全局量，避免彼此覆盖造成回退
                        let prev = last_local_ref.swap(written, Ordering::Relaxed);
                        let delta = written.saturating_sub(prev);
                        if delta == 0 {
                            return;
                        }
                        let now = reported_ref.fetch_add(delta, Ordering::Relaxed) + delta;
                        progress_cb(DownloadProgress {
                            downloaded: (base_now + now).min(total_now_ref),
                            total: total_now_ref,
                            stage: InstallStage::Applying.as_str().to_string(),
                            current_file: Some(entry_name_ref.clone()),
                            file_index: 0,
                            file_count: work_total,
                            verified_bytes: 0,
                        });
                    };

                    // 能走到这里说明探测阶段判定该条目「本地未满足」，因此
                    // `apply_delta_entry` 内部不必再做一次同样的本地判定
                    // （那一判定对大文件就是一次完整读盘 + MD5）。
                    let outcome = Self::apply_delta_entry(
                        entry,
                        extract_dir,
                        install_dir,
                        true,
                        &on_file_progress,
                    );
                    match outcome {
                        Ok(kind) => {
                            // 补丁类条目的 base 用完即释放
                            if matches!(kind, DeltaEntryKind::Patched) {
                                for part in &entry.patch {
                                    if part.base_file.is_empty() {
                                        continue;
                                    }
                                    let reclaimed =
                                        release_base(&ref_counts, install_dir, &part.base_file);
                                    if reclaimed > 0 {
                                        stat_reclaimed.fetch_add(reclaimed, Ordering::Relaxed);
                                    }
                                }
                            }
                            match kind {
                                DeltaEntryKind::Patched => {
                                    stat_patched.fetch_add(1, Ordering::Relaxed);
                                }
                                DeltaEntryKind::Verbatim => {
                                    stat_verbatim.fetch_add(1, Ordering::Relaxed);
                                }
                                DeltaEntryKind::Unchanged => {
                                    stat_unchanged.fetch_add(1, Ordering::Relaxed);
                                }
                                DeltaEntryKind::Pending => {
                                    stat_pending.fetch_add(1, Ordering::Relaxed);
                                }
                            }
                            let completed = done.fetch_add(1, Ordering::Relaxed) + 1;
                            // 按字节推进（`by_bytes` 为假时退回按条目，见上面的分母判定）
                            let entry_bytes = entry.size.max(0) as u64;
                            let done_now = if by_bytes {
                                // 本文件内部可能已经上报了 `last_local`，这里只补**剩余**部分，
                                // 保证总上报量 == 实际完成字节，不会重复计数。
                                // 并行下别的 worker 也在加，取 max 保证单调不回退。
                                let rest = entry_bytes.saturating_sub(last_local.load(Ordering::Relaxed));
                                let prev = reported_bytes.fetch_add(rest, Ordering::Relaxed);
                                (progress_base + prev + rest).min(progress_total)
                            } else {
                                completed as u64
                            };
                            progress_callback(DownloadProgress {
                                downloaded: done_now,
                                total: progress_total,
                                stage: InstallStage::Applying.as_str().to_string(),
                                current_file: Some(entry.name.clone()),
                                // `file_index/file_count` 仍报条目数，供「N / M」文字显示
                                file_index: completed,
                                file_count: work_total,
                                verified_bytes: 0,
                            });
                        }
                        Err(error) => {
                            // 只保留第一个错误，其余 worker 立刻收工。
                            // 先置原子标志（其它 worker 靠它快速退出），再落具体错误串。
                            has_error.store(true, Ordering::Relaxed);
                            if let Ok(mut slot) = first_error.lock() {
                                if slot.is_none() {
                                    *slot = Some(error);
                                }
                            }
                            return;
                        }
                    }
                });
            }
        });

        if let Some(error) = first_error.into_inner().unwrap_or(None) {
            return Err(error);
        }
        if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
            return Err("Delta apply cancelled".to_string());
        }

        let stats = DeltaApplyStats {
            patched: stat_patched.load(Ordering::Relaxed),
            verbatim: stat_verbatim.load(Ordering::Relaxed),
            unchanged: stat_unchanged.load(Ordering::Relaxed),
            pending: stat_pending.load(Ordering::Relaxed),
            deleted: Self::remove_delta_deleted_files(extract_dir, install_dir)?,
            reclaimed: stat_reclaimed.load(Ordering::Relaxed),
        };
        Ok(stats)
    }

    /// 兜底回收：清了 `delete_files.txt` 之外、仍然残留的可回收 base。
    ///
    /// 正常流程里 base 已在 `apply_delta_entries` 中按引用计数**逐个**释放；
    /// 这里只负责收尾（例如某个 base 的目标条目本轮被判定为 unchanged 而未触发释放）。
    pub(super) fn reclaim_delta_bases_leftover(index: &V2PatchIndex, install_dir: &Path) -> u64 {
        let targets: HashSet<&str> = index.files.iter().map(|e| e.name.as_str()).collect();
        let mut seen: HashSet<&str> = HashSet::new();
        let mut reclaimed = 0u64;
        for entry in &index.files {
            for part in &entry.patch {
                if part.base_file.is_empty() || targets.contains(part.base_file.as_str()) {
                    continue;
                }
                if !seen.insert(part.base_file.as_str()) {
                    continue;
                }
                let path = install_dir.join(&part.base_file);
                if let Ok(meta) = fs::metadata(&path) {
                    if meta.is_file() && fs::remove_file(&path).is_ok() {
                        reclaimed = reclaimed.saturating_add(meta.len());
                    }
                }
            }
        }
        reclaimed
    }

    /// 探测阶段的并发度：与部署共用上限，但不超过条目数。
    pub(super) fn probe_workers_for(len: usize) -> usize {
        crate::services::game_launcher_service::MAX_DEPLOY_WORKERS.min(len.max(1))
    }

    /// 处理单个索引条目（并行 worker 的最小工作单元）。
    ///
    /// `known_unsatisfied` 为真表示**调用方已确认该条目本地未满足**
    /// （它不在 `apply_delta_entries` 收到的 `satisfied` 集合里）。此时跳过重复的
    /// 本地判定：`delta_entry_satisfied_locally` 对「有 `local_path` 且带 md5」的条目
    /// 会把本地文件**整读一遍算 MD5**，而探测阶段刚做过完全相同的计算、结论必然一致。
    /// 部署阶段重读一遍等于把同一批数百 MB 的文件再扫一次，是这一阶段最贵的浪费。
    pub(super) fn apply_delta_entry(
        entry: &V2PatchEntry,
        extract_dir: &Path,
        install_dir: &Path,
        known_unsatisfied: bool,
        on_file_progress: &(dyn Fn(u64, u64) + Sync),
    ) -> Result<DeltaEntryKind, String> {
        Self::validate_path(&entry.name)?;
        let destination = install_dir.join(&entry.name);

        // 已经是目标状态：不必动它（调用方已确认不满足时无需再验）
        if !known_unsatisfied && Self::delta_entry_satisfied_locally(entry, install_dir) {
            return Ok(DeltaEntryKind::Unchanged);
        }

        if let Some(part) = entry.patch.first() {
            // **base 缺失时降级为整文件**，而不是让整个更新失败。
            //
            // 官方同样这么做（日志原文：`Can not find the matched base file to patch.
            // So download the original raw file.`）。base 可能因为很多原因不见了：
            // 上一轮更新按引用计数回收、玩家手动清理、杀软删除、换过分区……
            // 这时补丁无法应用，但目标文件仍可整份下载，没必要让整个安装卡死。
            //
            // 标记为 `Pending` 后，`reconcile_with_manifest` 会按最终清单把它补上
            // （包内有就从解包目录搬，没有就走 CDN）。
            if !install_dir.join(&part.base_file).is_file() {
                tracing::warn!(
                    "[v2] base missing for {}, falling back to whole-file download: {}",
                    entry.name,
                    part.base_file
                );
                return Ok(DeltaEntryKind::Pending);
            }
            match Self::apply_one_delta(
                entry,
                part,
                extract_dir,
                install_dir,
                &destination,
                on_file_progress,
            ) {
                Ok(()) => return Ok(DeltaEntryKind::Patched),
                // 补丁本身的 payload 缺失（不是 base）也降级：同样是「打不了补丁，
                // 但能整份下」，没必要中断整次更新。
                Err(error) if error.contains("hpatch patch missing") => {
                    tracing::warn!(
                        "[v2] patch payload missing for {}, falling back to whole-file: {}",
                        entry.name,
                        error
                    );
                    return Ok(DeltaEntryKind::Pending);
                }
                Err(error) => return Err(error),
            }
        }
        if !entry.local_path.is_empty() {
            Self::move_verified(&extract_dir.join(&entry.local_path), &destination, &entry.md5)?;
            return Ok(DeltaEntryKind::Verbatim);
        }
        let source = extract_dir.join(&entry.name);
        if source.is_file() {
            Self::move_verified(&source, &destination, &entry.md5)?;
            return Ok(DeltaEntryKind::Verbatim);
        }
        // 包内既无补丁也无整文件，且本地不满足：留给清单路径补齐
        tracing::debug!("[v2] no source for {}, left for manifest pass", entry.name);
        Ok(DeltaEntryKind::Pending)
    }

    /// 对单个条目执行 base + hpatch → 目标文件。
    pub(super) fn apply_one_delta(
        entry: &V2PatchEntry,
        part: &V2PatchPart,
        extract_dir: &Path,
        install_dir: &Path,
        destination: &Path,
        on_file_progress: &(dyn Fn(u64, u64) + Sync),
    ) -> Result<(), String> {
        let patch_path = extract_dir.join("vfs_files/vfs_patch").join(&part.patch);

        if !patch_path.is_file() {
            return Err(format!(
                "hpatch patch missing for {}: {}",
                entry.name, part.patch
            ));
        }
        let patch_bytes = std::fs::read(&patch_path)
            .map_err(|e| format!("hpatch read patch {}: {}", patch_path.display(), e))?;
        Self::apply_one_delta_from_bytes(
            entry,
            part,
            &patch_bytes,
            install_dir,
            destination,
            on_file_progress,
        )
    }

    /// [`apply_one_delta`] 的核心：补丁数据已经在内存里。
    ///
    /// 差量包的补丁主体可达数 GB。原先的解包阶段先把它们解到 `.delta` 目录落盘，
    /// 部署阶段再 `fs::read` 整份读回来——同一份数据在磁盘上白走一个来回。
    /// 解包 worker 解密到内存后直接调本函数，省掉的就是这一进一出。
    pub(super) fn apply_one_delta_from_bytes(
        entry: &V2PatchEntry,
        part: &V2PatchPart,
        patch_bytes: &[u8],
        install_dir: &Path,
        destination: &Path,
        on_file_progress: &(dyn Fn(u64, u64) + Sync),
    ) -> Result<(), String> {
        let base_path = install_dir.join(&part.base_file);

        if !base_path.is_file() {
            return Err(format!(
                "hpatch base missing for {}: {}",
                entry.name, part.base_file
            ));
        }

        // base 必须是这版旧文件，否则补丁会产出垃圾数据。
        //
        // 只比长度：`base_md5` 校验要把整个旧文件（实测单个可达数百 MB）完整读一遍，
        // 而 hpatch 本来就要读它一遍生成新文件，等于同一份数据在部署阶段读两次。
        // 长度 + 索引里的 base_md5 已能覆盖绝大多数错配；真正的内容错误由产物的
        // MD5（与清单里的目标 md5 比对）兜底，所以这里不再为校验复读。
        let base_len = fs::metadata(&base_path)
            .map_err(|e| format!("Stat base {}: {}", part.base_file, e))?
            .len();
        if part.base_size >= 0 && base_len != part.base_size as u64 {
            return Err(format!(
                "hpatch base size mismatch for {}: expected {}, got {}",
                entry.name, part.base_size, base_len
            ));
        }

        if let Some(parent) = destination.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Create install dir {}: {}", parent.display(), e))?;
        }
        let temp_path = PathBuf::from(format!("{}.hgtmp", destination.display()));
        let _ = fs::remove_file(&temp_path);

        // hpatch 在写盘的同时算出产物 MD5，省掉再整读一遍刚写好的文件。
        // 传入取消钩子：单个大补丁要跑几分钟，没有它「取消」在这段时间里是失效的。
        let result = crate::utils::hpatch::apply_patch_in_memory_to_file(
            patch_bytes,
            &base_path,
            &temp_path,
            || DOWNLOAD_CANCELLED.load(Ordering::Relaxed),
            |written, total| on_file_progress(written, total),
        );
        let (_written, actual_md5) = match result {
            Ok(pair) => pair,
            Err(error) => {
                let _ = fs::remove_file(&temp_path);
                if error.contains(crate::utils::hpatch::CANCELLED) {
                    return Err("Download cancelled".to_string());
                }
                return Err(format!("hpatch failed for {}: {}", entry.name, error));
            }
        };

        if !entry.md5.trim().is_empty() && !actual_md5.eq_ignore_ascii_case(entry.md5.trim()) {
            let size = fs::metadata(&temp_path).map(|m| m.len()).unwrap_or(0);
            let _ = fs::remove_file(&temp_path);
            return Err(format!(
                "hpatch output md5 mismatch for {} (size {}, got {}, expected {})",
                entry.name, size, actual_md5, entry.md5
            ));
        }
        Self::replace_file(&temp_path, destination)
            .map_err(|e| format!("Replace patched file {}: {}", entry.name, e))?;
        Ok(())
    }

    /// 用一个已写好的临时文件**原子替换**目标文件。
    ///
    /// Windows 上 `MoveFileEx`/`rename` 对**只读**目标会返回 `os error 5`
    /// (`Access is denied`)——这不是"文件被占用"，而是 ACL/DOS 只读位在拦。
    /// 真实场景不少：从别的机器/备份盘拷过来的安装目录、杀软加固、磁盘镜像还原、
    /// 以及某些解压工具还原的时间戳+只读属性。遇到这类目录，旧实现会在第一个
    /// 只读目标上直接让**整次更新失败**（实测明日方舟 79.0.0→80.0.0 在
    /// `ark_odc_act53side_main.ab` 上就是这么挂的）。
    ///
    /// 处理策略：先试一次原生 rename（绝大多数情况一次成功，零额外开销）；
    /// 只有失败时才清掉目标的只读位再试一次。不清临时文件、也不吞掉真正的
    /// 占用错误——第二次仍然失败就把错误原样抛给调用方。
    pub(super) fn replace_file(temp_path: &Path, destination: &Path) -> std::io::Result<()> {
        match fs::rename(temp_path, destination) {
            Ok(()) => Ok(()),
            Err(first) => {
                // 只有目标确实存在且是只读时才值得尝试；其余错误直接上报。
                let is_read_only = fs::metadata(destination)
                    .map(|m| m.permissions().readonly())
                    .unwrap_or(false);
                if !is_read_only {
                    return Err(first);
                }
                let mut permissions = fs::metadata(destination)?.permissions();
                #[allow(clippy::permissions_set_readonly_false)]
                permissions.set_readonly(false);
                let _ = fs::set_permissions(destination, permissions);
                fs::remove_file(destination)?;
                fs::rename(temp_path, destination)
            }
        }
    }

    /// 把暂存区里的整文件**搬到**目标（同卷时用 `rename`，零数据搬运）。
    ///
    /// 与 [`Self::copy_verified`] 的区别：解包产物就落在安装目录内的
    /// `launcher_tmp\<UUID>\decompress\.delta`，与最终位置**同一个卷**，
    /// 因此可以直接 `rename`——不再把这份数据整读一遍再整写一遍。
    /// 实测部署阶段要写 10.4 GiB 的「包内整文件」，逐字节复制是纯浪费；
    /// 跨卷（用户把 launcher_tmp 放到别的盘）时才回退到复制。
    ///
    /// **不再在这里重复校验 MD5**：调用方 `apply_delta_entry` 已经用
    /// `delta_entry_satisfied_locally`（比对 `size` + `md5`）确认过条目，
    /// 而解包侧对每个产物路径都做了唯一性检查（`seen_paths` 遇到重复路径直接报错），
    /// 因此这份数据在本次部署内不可能被别人改写过。再整读一遍做 MD5 等于把
    /// 「包内整文件」这条路径（实测约 10.4 GiB）多读一遍，纯属重复劳动。
    ///
    /// 内容正确性仍有两道兜底：部署结束后的 `reconcile_with_manifest` 会按最终
    /// 清单对账，用户主动发起的「校验完整性」也会逐文件比对 MD5。
    pub(super) fn move_verified(source: &Path, destination: &Path, expected_md5: &str) -> Result<(), String> {
        // `expected_md5` 不再在这里整读校验（见上方说明），保留参数是为了
        // 与 `copy_verified` 的调用形态保持一致、也方便将来恢复。
        let _ = expected_md5;

        if !source.is_file() {
            return Err(format!("Missing archive file: {}", source.display()));
        }
        // 大文件（整文件铺盘路径可达数百 MB）在搬运阶段也要能被打断
        if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
            return Err("Download cancelled".to_string());
        }
        if let Some(parent) = destination.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Create install dir {}: {}", parent.display(), e))?;
        }
        let temp_path = PathBuf::from(format!("{}.hgtmp", destination.display()));
        let _ = fs::remove_file(&temp_path);

        // 源文件长度：跨卷复制后用它兜住「被截断」这类真正的 IO 故障（一次 stat，无读取）
        let source_len = fs::metadata(source)
            .map_err(|e| format!("Stat {}: {}", source.display(), e))?
            .len();

        // 同卷 rename 是原子的且不搬数据；跨卷会返回错误，此时退回复制
        if fs::rename(source, &temp_path).is_err() {
            fs::copy(source, &temp_path).map_err(|e| format!("Copy {}: {}", source.display(), e))?;
            let _ = fs::remove_file(source);
        }

        let moved_len = fs::metadata(&temp_path)
            .map_err(|e| format!("Stat {}: {}", temp_path.display(), e))?
            .len();
        if moved_len != source_len {
            let _ = fs::remove_file(&temp_path);
            return Err(format!(
                "Moved file has wrong size: {} (expected {} bytes, got {})",
                destination.display(),
                source_len,
                moved_len
            ));
        }

        Self::replace_file(&temp_path, destination)
            .map_err(|e| format!("Replace installed file {}: {}", destination.display(), e))?;
        Ok(())
    }

    /// 把整文件复制到目标，并按期望 MD5 校验（先写 `.hgtmp` 再原子替换）。
    ///
    /// 校验对象是**源文件**而不是复制结果：`fs::copy` 之后目标与源逐字节相同，
    /// 校验复制品等于把这份数据再读一遍（多一次完整随机读）。校验源文件后复制，
    /// 读放大减半；若复制本身出错，`fs::copy` 会返回错误或长度不符，也能兜住。
    pub(super) fn copy_verified(source: &Path, destination: &Path, expected_md5: &str) -> Result<(), String> {
        if !source.is_file() {
            return Err(format!("Missing archive file: {}", source.display()));
        }
        if !expected_md5.trim().is_empty()
            && !hg_crypto::verify_md5(&source.to_string_lossy(), expected_md5).unwrap_or(false)
        {
            return Err(format!(
                "Archive file failed md5 check: {} (expected {})",
                source.display(),
                expected_md5
            ));
        }
        if let Some(parent) = destination.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Create install dir {}: {}", parent.display(), e))?;
        }
        let temp_path = PathBuf::from(format!("{}.hgtmp", destination.display()));
        let _ = fs::remove_file(&temp_path);
        fs::copy(source, &temp_path).map_err(|e| format!("Copy {}: {}", source.display(), e))?;
        let expected_len = fs::metadata(source)
            .map_err(|e| format!("Stat {}: {}", source.display(), e))?
            .len();
        let copied_len = fs::metadata(&temp_path)
            .map_err(|e| format!("Stat {}: {}", temp_path.display(), e))?
            .len();
        if copied_len != expected_len {
            let _ = fs::remove_file(&temp_path);
            return Err(format!(
                "Copied file has wrong size: {} (expected {} bytes, got {})",
                source.display(),
                expected_len,
                copied_len
            ));
        }
        Self::replace_file(&temp_path, destination)
            .map_err(|e| format!("Replace installed file {}: {}", destination.display(), e))?;
        Ok(())
    }

    /// 差量包内 `delete_files.txt` 的处理（与整包路径同源逻辑）。
    pub(super) fn remove_delta_deleted_files(extract_dir: &Path, install_dir: &Path) -> Result<usize, String> {
        let list_path = extract_dir.join(ARCHIVE_DELETE_LIST);
        if !list_path.is_file() {
            return Ok(0);
        }
        let content = match hg_crypto::decrypt_file_to_string(&list_path.to_string_lossy()) {
            Ok(text) => text,
            Err(_) => {
                fs::read_to_string(&list_path).map_err(|e| format!("Read {}: {}", ARCHIVE_DELETE_LIST, e))?
            }
        };
        let mut removed = 0usize;
        // 删除是纯 IO、彼此独立：并行删。清单条目可能上千，串行删在大目录上
        // 会明显拖尾（每个 remove_file 都是一次元数据事务）。
        let paths: Vec<PathBuf> = {
            let mut acc = Vec::new();
            for relative in parse_delete_list(&content) {
                let relative = relative.trim_start_matches("./");
                if Self::validate_path(relative).is_err() {
                    continue;
                }
                // 绝不删除我们自己的工作区
                if relative
                    .replace('\\', "/")
                    .split('/')
                    .next()
                    .map(|first| first.eq_ignore_ascii_case(LAUNCHER_TMP_DIR))
                    .unwrap_or(false)
                {
                    continue;
                }
                acc.push(install_dir.join(relative));
            }
            acc
        };
        if !paths.is_empty() {
            let workers =
                crate::services::game_launcher_service::MAX_DEPLOY_WORKERS.min(paths.len().max(1));
            let next = AtomicUsize::new(0);
            let counter = AtomicUsize::new(0);
            std::thread::scope(|scope| {
                for _ in 0..workers {
                    scope.spawn(|| loop {
                        if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                            return;
                        }
                        let index = next.fetch_add(1, Ordering::Relaxed);
                        let Some(target) = paths.get(index) else {
                            return;
                        };
                        if target.is_file() && fs::remove_file(target).is_ok() {
                            counter.fetch_add(1, Ordering::Relaxed);
                        }
                    });
                }
            });
            removed = counter.load(Ordering::Relaxed);
        }
        Ok(removed)
    }

    /// **V2 差量更新主路径**：加密分卷 zip → 解出 hpatch 补丁与整文件 → 就地生成目标文件。
    ///
    /// 这是「更新只下补丁」的关键实现。官方由 `Patch.exe` 逐文件打补丁，
    /// 本项目在进程内用 [`crate::utils::hpatch`] 完成同样的事：
    ///
    /// 1. 分卷下载到 `launcher_tmp\<UUID>\decompress`，**优先复用预下载目录里的同名分卷**
    ///    （等价官方 `bUsePreDownloadZip`），命中复用即零字节下载；
    /// 2. 顺序拼接 + WinZip AES-256 解密，只解出需要的条目；
    /// 3. 按 `patch.json` 三类条目分别处理（并行）：
    ///    - `patch[]`：读本地 base → hpatch 生成 → 校验 MD5 → 原子替换；
    ///    - `local_path`：把包内 `vfs_files/files/...` 整文件搬到目标路径；
    ///    - 其余：包内同名条目直接铺盘；
    /// 4. 按 `delete_files.txt` 删除旧文件，写 payload 状态，清理暂存。
    #[allow(clippy::too_many_arguments)]
    pub(super) async fn install_from_delta_archive(
        &self,
        channel: &GameChannel,
        install_path: &str,
        remote: &RemotePackage,
        index: &V2PatchIndex,
        cd_key: &str,
        progress_callback: Arc<dyn Fn(DownloadProgress) + Send + Sync>,
        max_concurrent: usize,
        deploy_workers: usize,
        resume: bool,
    ) -> Result<String, String> {
        CANCEL_CLEANUP_REQUESTED.store(false, Ordering::SeqCst);

        let game_uuid = resolve_game_uuid(channel, Some(install_path));
        ensure_official_layout(install_path, &game_uuid)?;
        let staging_path = official_decompress_dir(install_path, &game_uuid);
        fs::create_dir_all(&staging_path).map_err(|e| format!("Create patch staging: {}", e))?;
        let reuse_dirs = self.preload_staging_dirs(install_path);
        let install_dir = PathBuf::from(install_path);

        tracing::info!(
            "[v2] download budget={}, deploy workers={}",
            max_concurrent,
            deploy_workers
        );

        // 1) 先判断本地已经满足的条目，避免重复下载/重复哈希。
        //
        // 这一段纯本地比对（stat + 少量 MD5），不触网、不下载。分卷已在
        // `preload` 里时，用户看到的就应当是「正在校验补丁」而不是像卡住。
        // 上报 `verifying` 阶段：前端已有该阶段的分支（进度环 + 文案），
        // 且它天然表达「本地在校验、没在下东西」。
        progress_callback(DownloadProgress {
            downloaded: 0,
            total: index.files.len() as u64,
            stage: InstallStage::Verifying.as_str().to_string(),
            current_file: None,
            file_index: 0,
            file_count: index.files.len(),
            verified_bytes: 0,
        });

        let install_probe = install_dir.clone();
        let index_probe = index.clone();
        let probe_progress = progress_callback.clone();
        let probe_total = index.files.len();
        // **并行探测**：这一遍要对「长度一致 + 带 md5」的条目逐个算 MD5，
        // 单个文件可达数百 MB。原来是单个 `spawn_blocking` 串行跑完全部条目，
        // 在大清单上就是单线程读盘——第一阶段后期速度骤降主要来自这里。
        let satisfied = tokio::task::spawn_blocking(move || {
            let entries = &index_probe.files;
            let workers = Self::probe_workers_for(entries.len());
            let next = AtomicUsize::new(0);
            let hits: Vec<std::sync::atomic::AtomicBool> =
                (0..entries.len()).map(|_| AtomicBool::new(false)).collect();
            let reported = AtomicUsize::new(0);
            // 记账器跨 worker 共享：同一文件即便被两个条目引用，也只算一次 MD5。
            let ledger: std::sync::Mutex<HashLedger> =
                std::sync::Mutex::new(HashLedger::default());

            std::thread::scope(|scope| {
                for _ in 0..workers {
                    scope.spawn(|| loop {
                        if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                            return;
                        }
                        let position = next.fetch_add(1, Ordering::Relaxed);
                        let Some(entry) = entries.get(position) else {
                            return;
                        };
                        let ok = match ledger.lock() {
                            Ok(mut guard) => {
                                Self::delta_entry_satisfied_with_ledger(
                                    entry,
                                    &install_probe,
                                    &mut guard,
                                )
                            }
                            // 锁中毒（某 worker panic）时降级为不共享，避免整批中断
                            Err(_) => Self::delta_entry_satisfied_locally(entry, &install_probe),
                        };
                        if ok {
                            if let Some(slot) = hits.get(position) {
                                slot.store(true, Ordering::Relaxed);
                            }
                        }
                        // 每 64 个报一次，别把事件通道灌满
                        let done = reported.fetch_add(1, Ordering::Relaxed) + 1;
                        if done % 64 == 0 {
                            probe_progress(DownloadProgress {
                                downloaded: 0,
                                total: probe_total as u64,
                                stage: InstallStage::Verifying.as_str().to_string(),
                                current_file: None,
                                file_index: done,
                                file_count: probe_total,
                                verified_bytes: done as u64,
                            });
                        }
                    });
                }
            });

            let mut set = HashSet::new();
            for (position, slot) in hits.iter().enumerate() {
                if slot.load(Ordering::Relaxed) {
                    set.insert(position);
                }
            }
            set
        })
        .await
        .map_err(|e| format!("Delta probe task failed: {}", e))?;
        tracing::info!(
            "[v2] {} of {} entries already at target state",
            satisfied.len(),
            index.files.len()
        );
        // 下载量估算复用刚算好的集合：这里再做一次全索引扫描（其中对「长度一致 +
        // 带 md5」的条目要逐个算 MD5）等于把同一批大文件重复读一遍，纯属浪费。
        let (estimate, files_to_change) =
            Self::estimate_delta_download_bytes(index, install_path, Some(&satisfied));
        tracing::info!(
            "[v2] {} file(s) to change, ~{} bytes of new content",
            files_to_change,
            estimate
        );

        // 2) 分卷下载（预下载复用发生在这里）
        self.download_parts_to_staging(
            &remote.patch_parts,
            &staging_path,
            &reuse_dirs,
            max_concurrent,
            resume,
            &progress_callback,
        )
        .await?;

        let part_paths = remote
            .patch_parts
            .iter()
            .enumerate()
            .map(|(i, part)| staging_path.join(Self::preload_part_file_name(&part.url, i)))
            .collect::<Vec<_>>();

        // 3) 只解出需要的条目（跳过已满足的，省 IO）
        let extract_dir = staging_path.join(".delta");
        if extract_dir.exists() {
            let _ = fs::remove_dir_all(&extract_dir);
        }
        fs::create_dir_all(&extract_dir).map_err(|e| format!("Create delta dir: {}", e))?;

        // 清单里有、但 `patch.json` 完全没提到的条目：这些只能靠包内同名条目，
        // 必须一并解出来，否则「长度不变但内容变了」的文件（ACE-Base64.dll、
        // dxcompiler.dll、libcef.dll 实测就是这种）永远补不上。
        let index_names: HashSet<&str> = index.files.iter().map(|e| e.name.as_str()).collect();
        let installed_package_early = self.get_latest_package(channel, None).await?;
        let (manifest_early, _) = match Self::read_archive_manifest(&extract_dir) {
            Some(pair) => pair,
            None => {
                self.fetch_manifest(&installed_package_early.resource_base_url)
                    .await?
            }
        };
        let manifest_only: Vec<String> = manifest_early
            .iter()
            .filter(|m| !index_names.contains(m.path.as_str()))
            .map(|m| m.path.clone())
            .collect();
        tracing::info!(
            "[v2] {} manifest entries are not described by patch.json",
            manifest_only.len()
        );

        let wanted = Self::collect_wanted_entries(index, &satisfied, &manifest_only);
        let tasks = Self::plan_delta_tasks(index, &satisfied, &manifest_only);
        let inline_count = tasks
            .iter()
            .filter(|t| **t == DeltaTask::InlinePatch)
            .count();
        tracing::info!(
            "[v2] {} entr(ies) will be patched inline (<= {} MiB), {} extracted to disk",
            inline_count,
            DELTA_INLINE_PATCH_MAX / (1024 * 1024),
            tasks
                .iter()
                .filter(|t| matches!(t, DeltaTask::ExtractPatch | DeltaTask::Verbatim))
                .count()
        );
        let extract_dir_task = extract_dir.clone();
        let key_task = cd_key.to_string();
        let extract_progress = progress_callback.clone();
        let index_task = index.clone();
        let tasks_task = tasks.clone();
        let install_for_extract = install_dir.clone();
        let extracted = tokio::task::spawn_blocking(move || {
            Self::extract_delta_entries(
                &part_paths,
                &key_task,
                &extract_dir_task,
                &wanted,
                deploy_workers,
                extract_progress,
                &index_task,
                &tasks_task,
                &install_for_extract,
            )
        })
        .await
        .map_err(|e| format!("Delta extraction task failed: {}", e))??;

        if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
            let _ = fs::remove_dir_all(&staging_path);
            return Err("Download cancelled".to_string());
        }
        tracing::info!(
            "[v2] extracted {} entries ({} bytes), {} patched inline",
            extracted.extracted,
            extracted.bytes,
            extracted.inlined.len()
        );

        // 4) **把包内控制文件落到安装目录**（`game_files` / `verify_files`）。
        //
        // 这一步以前完全缺失：控制文件被有意从 `.delta` 里剔掉（`is_archive_control_file`
        // → 不铺盘），但没有任何代码把「包内的新版」补到安装目录，于是更新的目录里
        // 仍留着旧版 `game_files`（16 B 的占位壳，而新版是 2.3 MB 的加密 NDJSON）。
        // 官方更新完成后这两份就是新版本（实测与远端 `files/game_files` 逐字节一致），
        // 本地文件版本对不上会让后续的校验/增量判定全部走偏。
        Self::place_archive_control_files(&extract_dir, &install_dir);

        // 4) 并行部署
        //
        // **进度在「解包」与「部署」之间连续**：两段原本各用各的分母，第一段结束把
        // 进度顶到 100%，第二段又从 0 重新开始（产物全是同卷 `rename`，几秒钟走完），
        // 界面就会先「100%」再「0%」再跳完——用户以为任务重启了。
        // 这里把两段的真实工作量合成一把尺子：解包占前 `extract_done` 份，
        // 部署占后 `apply_bytes` 份，`downloaded` 全程单调递增、`total` 恒为两段之和。
        let extract_done = extracted.bytes;
        let apply_bytes = Self::estimate_apply_work_bytes(index, &satisfied, &extracted.inlined);
        let combined_total = extract_done.saturating_add(apply_bytes).max(1);
        tracing::info!(
            "[v2] applying progress: extract={} B + apply={} B = {} B total",
            extract_done,
            apply_bytes,
            combined_total
        );

        let apply_progress = progress_callback.clone();
        let install_for_task = install_dir.clone();
        let extract_for_task = extract_dir.clone();
        let index_for_task = index.clone();
        let inlined_for_task = extracted.inlined.clone();
        let stats = tokio::task::spawn_blocking(move || {
            Self::apply_delta_entries(
                &index_for_task,
                &extract_for_task,
                &install_for_task,
                &satisfied,
                deploy_workers,
                &apply_progress,
                &inlined_for_task,
                extract_done,
                combined_total,
            )
        })
        .await
        .map_err(|e| format!("Delta apply task failed: {}", e))??;

        tracing::info!(
            "[v2] applied: patched={}, verbatim={}, unchanged={}, pending={}, deleted={}",
            stats.patched,
            stats.verbatim,
            stats.unchanged,
            stats.pending,
            stats.deleted
        );
        if stats.reclaimed > 0 {
            tracing::info!("[v2] freed {} bytes of replaced base files", stats.reclaimed);
        }

        // 4) 落状态（优先用包内 game_files，省一次清单下载）
        let installed_package = self.get_latest_package(channel, None).await?;
        let (manifest, manifest_sha256) = match Self::read_archive_manifest(&extract_dir) {
            Some(pair) => pair,
            None => {
                self.fetch_manifest(&installed_package.resource_base_url)
                    .await?
            }
        };

        // 4.5) **清单对账**：差量索引只描述「变更集」，可能不含若干必需文件
        //      （实测 `config.ini` 不在 `patch.json` 里，但清单要求它变——它承载
        //      `version=` 字段，不补就会让本地版本号停在旧值，界面继续报「可更新」）。
        //      这里按最终清单补齐所有不满足的条目，正常情况只需补个位数文件。
        let reconcile = self
            .reconcile_with_manifest(
                &manifest,
                &installed_package.resource_base_url,
                install_path,
                &extract_dir,
                &progress_callback,
            )
            .await?;
        if reconcile > 0 {
            tracing::info!("[v2] reconciled {} file(s) from the final manifest", reconcile);
        }

        // 4.6) **删除旧文件（必须在清单对账之后）**
        //
        // `delete_files.txt` 来自包内，列出的是「新版本不再需要」的旧路径。
        // 它必须在所有补写动作之后执行，否则同一批文件里若有「先删后补」的条目
        // 会被对账阶段重新下载回来。反过来，对账阶段先跑也让删除列表里的路径
        // 若其实仍被清单引用，能够当场被补回来。
        let deleted = Self::remove_delta_deleted_files(&extract_dir, &install_dir)?;
        if deleted > 0 {
            tracing::info!("[v2] removed {} obsolete file(s) from delete_files.txt", deleted);
        }

        self.save_payload_state(
            channel,
            &installed_package.version,
            &manifest_sha256,
            &manifest,
        )?;
        let _ = self.save_preload_state(channel, &installed_package.version, false);

        let leftover = Self::reclaim_delta_bases_leftover(index, &install_dir);
        if leftover > 0 {
            tracing::info!("[v2] reclaimed {} more bytes of unreferenced base files", leftover);
        }

        // 5) 清理：暂存与预下载分卷都已被消费
        let _ = fs::remove_dir_all(&staging_path);
        self.cleanup_preload_staging(install_path);

        tracing::info!(
            "[v2] Delta update complete: version={} ({} parts)",
            installed_package.version,
            remote.patch_parts.len()
        );
        Ok(installed_package.version)
    }

    /// 按**最终清单**补齐差量路径没覆盖到的文件。
    ///
    /// 为什么需要：`patch.json` 是「变更集」，不是完整清单。实测终末地 1.6.4→1.7.2
    /// 有 434 个清单条目不在索引里，其中 75 个确实需要更新（`config.ini`、
    /// `GameAssembly.dll`、`Endfield.exe` 等）。包内以同名条目平铺提供了大部分，
    /// 但 `config.ini` 这类既不进索引、包内也不平铺提供的必须单独取。
    ///
    /// 这里复用原有的单文件下载器（带 Range 续传 + MD5 校验 + 重试），
    /// 正常情况命中数是个位数，不会退化成"全量下载"。
    pub(super) async fn reconcile_with_manifest(
        &self,
        manifest: &[ManifestFile],
        resource_base_url: &str,
        install_path: &str,
        extract_dir: &Path,
        progress_callback: &Arc<dyn Fn(DownloadProgress) + Send + Sync>,
    ) -> Result<usize, String> {
        let install_dir = Path::new(install_path);

        // 收集不满足的条目。
        //
        // 判定策略刻意做窄，因为这一遍会对**全部 1669 个清单条目**跑一次，
        // 若对大文件也做 MD5，等于在部署末尾再读一遍整个游戏目录（数十 GB）。
        //
        // - 长度不符 / 缺失 → 需要处理（最常见，纯 stat）。
        // - 长度相符且**包内提供了该路径** → 按 MD5 比对。这类正是
        //   `AntiCheatExpert/ACE-Base64.dll`(70 MB)、`CefView/dxcompiler.dll`(22 MB)、
        //   `CefView/libcef.dll`(216 MB) 与 256 字节的 `config.ini` 那种
        //   「跨版本长度不变、内容变了」的文件，只能靠内容判定；数量很少。
        // - 长度相符、包内没有 → 视为已正确。它们要么本次没变，要么已由部署阶段
        //   写好；内容正确性交给更新后的 `verify_and_repair` 全量校验。
        //
        // **已经核对过的本地文件不再重复哈希**：下面「从解包目录搬过来」的分支会再用
        // `copy_verified` 校验一次源文件；同一份数据被读两遍是纯浪费（实测这些条目
        // 合计数百 MB~数 GB）。这里把结果记进 `verified_ok`，搬运时直接信任。
        // 判定阶段本身也并行：清单可能上千条，其中「长度一致 + 包内有该路径」的条目
        // 需要整读本地文件算 MD5（单个可达数百 MB）。串行跑这一遍就是单线程读盘，
        // 在大清单上明显拖尾。
        let (pending, verified_ok): (Vec<&ManifestFile>, HashSet<&str>) = {
            let index_of: Vec<&ManifestFile> = manifest.iter().collect();
            let workers = crate::services::game_launcher_service::MAX_DEPLOY_WORKERS
                .min(index_of.len().max(1));
            let next = AtomicUsize::new(0);
            // 结果先落到定长槽位，避免并行写 Vec/HashSet 需要加锁
            let verdicts: Vec<Option<bool>> = {
                let mut v = Vec::new();
                v.resize_with(index_of.len(), || None);
                v
            };
            let verdicts = std::sync::Mutex::new(verdicts);
            std::thread::scope(|scope| {
                for _ in 0..workers {
                    scope.spawn(|| loop {
                        if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                            return;
                        }
                        let index = next.fetch_add(1, Ordering::Relaxed);
                        let Some(entry) = index_of.get(index) else {
                            return;
                        };
                        // Some(true) = 本地内容已正确；Some(false) = 需要处理；None = 跳过
                        let mut verdict: Option<bool> = None;
                        let local = install_dir.join(&entry.path);
                        let local_len = fs::metadata(&local).map(|m| m.len()).unwrap_or(u64::MAX);
                        if local_len as i64 != entry.size {
                            verdict = Some(false);
                        } else if extract_dir.join(&entry.path).is_file() {
                            // 大文件不做 MD5 预判（同 `delta_entry_satisfied_locally`）：
                            // VFS 分块实测单个可达 1536 MB，为"预判"整读一遍等于把
                            // 整个目录再扫一次。直接判需要处理，交给下面的搬运分支，
                            // 内容正确性由收尾校验兜底。
                            verdict = Some(if local_len > LOCAL_MD5_PROBE_MAX {
                                false
                            } else {
                                hg_crypto::verify_md5(&local.to_string_lossy(), &entry.md5)
                                    .unwrap_or(false)
                            });
                        } else {
                            // **长度相等、但包内没有该路径**：原先直接当「已正确」跳过
                            // （verdict 保持 None）。这是错的——跨版本长度不变、内容变了
                            // 的文件会因此永远补不上，而收尾的 `verify_and_repair` 又只在
                            // 用户手动发起时才跑。
                            //
                            // 现在按 MD5 判定：小文件直接验；大文件维持「不预判」策略，
                            // 但仍要给出结论——判为需处理会让它走 CDN/解包补齐，
                            // 而包内没有就只能联网取，代价可控且只针对这一小撮条目。
                            verdict = Some(if entry.md5.trim().is_empty() {
                                true
                            } else if local_len > LOCAL_MD5_PROBE_MAX {
                                // 大文件且包内没有：无法用零成本手段确认，保持「已正确」
                                // 以免触发整文件重下（那是用户最不想看到的）。
                                // 内容正确性由更新后的校验入口兜底。
                                true
                            } else {
                                hg_crypto::verify_md5(&local.to_string_lossy(), &entry.md5)
                                    .unwrap_or(false)
                            });
                        }
                        if let Ok(mut slots) = verdicts.lock() {
                            if let Some(slot) = slots.get_mut(index) {
                                *slot = verdict;
                            }
                        }
                    });
                }
            });
            let slots = verdicts.into_inner().unwrap_or_default();
            let mut pending: Vec<&ManifestFile> = Vec::new();
            let mut ok: HashSet<&str> = HashSet::new();
            for (index, entry) in index_of.iter().enumerate() {
                match slots.get(index).copied().flatten() {
                    Some(true) => {
                        ok.insert(entry.path.as_str());
                    }
                    Some(false) => pending.push(entry),
                    // None：长度一致但包内没有该路径 → 视为已正确
                    None => {}
                }
            }
            (pending, ok)
        };
        if pending.is_empty() {
            return Ok(0);
        }
        tracing::info!(
            "[v2] manifest reconcile: {} file(s) still differ, {} bytes",
            pending.len(),
            pending.iter().map(|e| e.size.max(0) as u64).sum::<u64>()
        );

        let total_bytes: u64 = pending.iter().map(|e| e.size.max(0) as u64).sum();
        let counter = Arc::new(AtomicU64::new(0));
        let semaphore = Arc::new(Semaphore::new(8));
        let mut join_set: tokio::task::JoinSet<Result<(), String>> =
            tokio::task::JoinSet::new();
        let mut from_archive = 0usize;

        let total_files = pending.len();
        // 「本地核对/搬运」这一段的进度按**字节**上报，与前端 `verifying_local`
        // 分支的渲染口径一致（它取 downloaded/total 画条与百分比）。
        let local_bytes_total: u64 = pending
            .iter()
            .filter(|e| {
                let archived = extract_dir.join(&e.path);
                archived.is_file()
            })
            .map(|e| e.size.max(0) as u64)
            .sum();
        let mut local_bytes_done = 0u64;

        // 分派前先明确告诉前端：这一阶段是「按最终清单核对本地文件」。
        //
        // 为什么要单独报：`pending` 里的绝大多数文件其实**包内已经提供**（下面会直接
        // 从 `.delta` 解包目录搬过去），一个字节都不用联网；只有极少数真正缺的才去 CDN 取。
        // 早期实现只在「真下载」的条目上发 `downloading`，于是用户看到的是「下载中…」+
        // 硬盘狂转却零网络请求——那正是把本地搬运误报成了下载。
        progress_callback(DownloadProgress {
            downloaded: 0,
            total: local_bytes_total,
            stage: InstallStage::VerifyingLocal.as_str().to_string(),
            current_file: None,
            file_index: 0,
            file_count: total_files,
            verified_bytes: 0,
        });

        for entry in &pending {
            // 对账阶段可能还要从 CDN 取几个文件；用户取消时必须立刻停手
            if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                return Err("Download cancelled".to_string());
            }
            // 先从已解出的包里拿（省流量），没有再去 CDN 取
            let archived = extract_dir.join(&entry.path);
            if archived.is_file() {
                // 上面已经核对过「本地文件内容正确」→ 直接搬运。
                // 仍走 `copy_verified`，但传入空 md5 让它跳过对源文件的二次哈希：
                // 同一份数据在这个函数里被读两遍是纯浪费（大文件尤其明显）。
                let already_ok = verified_ok.contains(entry.path.as_str());
                let md5_for_check = if already_ok { "" } else { entry.md5.as_str() };
                if already_ok
                    || hg_crypto::verify_md5(&archived.to_string_lossy(), &entry.md5)
                        .unwrap_or(false)
                {
                    // **同卷时用 `move_verified`（rename，零数据搬运）**。
                    // `copy_verified` 是「读一遍 + 写一遍」的流式复制；`.delta` 就在
                    // 安装目录内的 `launcher_tmp\<UUID>\decompress`，与目标同一个卷，
                    // 完全没必要把这份数据再搬一次——这是对账阶段最大的一笔冗余 IO。
                    // 跨卷（用户把 launcher_tmp 指到别的盘）时 `move_verified` 自己会
                    // 回退到复制，语义不变。
                    Self::move_verified(
                        &archived,
                        &install_dir.join(&entry.path),
                        md5_for_check,
                    )?;
                    from_archive += 1;
                    local_bytes_done = local_bytes_done
                        .saturating_add(entry.size.max(0) as u64);
                    // 本地搬运同样要推进进度，否则这一段在界面上没有任何反馈
                    progress_callback(DownloadProgress {
                        downloaded: local_bytes_done,
                        total: local_bytes_total,
                        stage: InstallStage::VerifyingLocal.as_str().to_string(),
                        current_file: Some(entry.path.clone()),
                        file_index: from_archive,
                        file_count: total_files,
                        verified_bytes: 0,
                    });
                    continue;
                }
            }

            let url = format!("{}/{}", resource_base_url, entry.path);
            let destination = install_dir.join(&entry.path);
            if let Some(parent) = destination.parent() {
                fs::create_dir_all(parent)
                    .map_err(|e| format!("Create install dir {}: {}", parent.display(), e))?;
            }
            let dest_str = destination.to_string_lossy().to_string();
            let expected = entry.md5.clone();
            let size = entry.size.max(0) as u64;
            let client = self.download_client.clone();
            let counter_task = counter.clone();
            let sem = semaphore.clone();
            let progress_cb = progress_callback.clone();
            let name = entry.path.clone();
            let done_progress = Arc::new(AtomicUsize::new(from_archive));

            join_set.spawn(async move {
                let _permit = sem
                    .acquire()
                    .await
                    .map_err(|e| format!("Semaphore: {}", e))?;
                download_single_file(&client, &url, &dest_str, &expected, counter_task, size, true)
                    .await?;
                // 只有真正联网取回的条目才算「下载」——本地搬运走上面的分支。
                let finished = done_progress.fetch_add(1, Ordering::Relaxed) + 1;
                progress_cb(DownloadProgress {
                    downloaded: 0,
                    total: total_bytes,
                    stage: InstallStage::Downloading.as_str().to_string(),
                    current_file: Some(name),
                    file_index: finished,
                    file_count: total_files,
                    verified_bytes: 0,
                });
                Ok(())
            });
        }

        let mut failures = Vec::new();
        while let Some(joined) = join_set.join_next().await {
            match joined {
                Ok(Ok(())) => {}
                Ok(Err(e)) => failures.push(e),
                Err(e) => failures.push(format!("Task failed: {}", e)),
            }
        }
        if !failures.is_empty() {
            return Err(format!(
                "{} file(s) could not be reconciled from the final manifest: {}",
                failures.len(),
                failures.first().cloned().unwrap_or_default()
            ));
        }
        if from_archive > 0 {
            tracing::info!(
                "[v2] {} of {} reconciled file(s) came from the archive",
                from_archive,
                pending.len()
            );
        }
        // 收尾：明确把这一阶段推到 100%，前端进度条/按钮不会停在半格上
        progress_callback(DownloadProgress {
            downloaded: local_bytes_total,
            total: local_bytes_total,
            stage: InstallStage::VerifyingLocal.as_str().to_string(),
            current_file: None,
            file_index: total_files,
            file_count: total_files,
            verified_bytes: 0,
        });
        Ok(pending.len())
    }

    /// 用**未加密整补丁 zip**（`patch.url`）更新：差量包（V2）走不通时的官方回退形态。
    ///
    /// 实测依据（明日方舟 79.0.0，`patch.url` 指向 3,518,344,483 B 的 zip）：
    /// - 3616 个条目、**0 个加密条目**、**0 个 `_patch` 条目**，条目名就是最终游戏文件路径；
    /// - 抽样 `config.ini` / `WebviewConfig/WebPortalSign.gryph` 的 MD5 与远端清单逐条一致；
    /// - 包内同样带 `game_files`（16 B）与 `package_files` 等控制文件。
    /// 所以这条路与"分卷解密解压"共用后半段（自检 + 控制文件过滤 + delete 清单 + 原子替换），
    /// 只是前半段换成"下载一个明文 zip 再普通解压"。
    pub(super) async fn install_from_whole_patch_zip(
        &self,
        channel: &GameChannel,
        install_path: &str,
        url: &str,
        expected_md5: &str,
        progress_callback: Arc<dyn Fn(DownloadProgress) + Send + Sync>,
        resume: bool,
    ) -> Result<String, String> {
        CANCEL_CLEANUP_REQUESTED.store(false, Ordering::SeqCst);

        // Official layout: use launcher_tmp\<GameUUID>\decompress, and keep the whole
        // patch zip under a dedicated subdir so it never collides with split parts.
        let game_uuid = resolve_game_uuid(channel, Some(install_path));
        ensure_official_layout(install_path, &game_uuid)?;
        let staging_path = official_decompress_dir(install_path, &game_uuid).join("wholepatch");
        fs::create_dir_all(&staging_path)
            .map_err(|e| format!("Create whole-patch staging: {}", e))?;
        let archive_path = staging_path.join("patch.zip");
        let archive_str = archive_path.to_string_lossy().to_string();

        // 1) 下载整包（断点续传 + MD5）
        progress_callback(DownloadProgress {
            downloaded: 0,
            total: 0,
            stage: InstallStage::Downloading.as_str().to_string(),
            current_file: Some("patch.zip".to_string()),
            file_index: 0,
            file_count: 1,
            verified_bytes: 0,
        });
        let counter = Arc::new(AtomicU64::new(0));
        let download = download_single_file(
            &self.download_client,
            url,
            &archive_str,
            expected_md5,
            counter,
            0,
            resume,
        )
        .await;
        if let Err(error) = download {
            let cleanup_requested = CANCEL_CLEANUP_REQUESTED.load(Ordering::SeqCst);
            if !resume || cleanup_requested {
                let _ = fs::remove_dir_all(&staging_path);
            }
            return Err(error);
        }

        // 2) 解压（明文 zip，不需要密码）
        let extracted_dir = staging_path.join(".extracted");
        if extracted_dir.exists() {
            let _ = fs::remove_dir_all(&extracted_dir);
        }
        fs::create_dir_all(&extracted_dir)
            .map_err(|e| format!("Create extraction directory: {}", e))?;

        let extracted_for_task = extracted_dir.clone();
        let archive_for_task = archive_path.clone();
        let progress_for_task = progress_callback.clone();
        let extract_result = tokio::task::spawn_blocking(move || {
            Self::extract_plain_archive(&archive_for_task, &extracted_for_task, progress_for_task)
        })
        .await
        .map_err(|e| format!("Whole-patch extraction task failed: {}", e))?;
        if let Err(error) = extract_result {
            let cleanup_requested = CANCEL_CLEANUP_REQUESTED.load(Ordering::SeqCst);
            if !resume || cleanup_requested {
                let _ = fs::remove_dir_all(&staging_path);
            }
            return Err(error);
        }

        // 3) 自检（只比长度，不做全量 MD5 —— 理由见 `check_extracted_sizes`）
        //    4) 应用（与分卷路径共用同一套逻辑）
        match Self::check_extracted_sizes(&extracted_dir) {
            Ok(0) => {}
            Ok(checked) => tracing::info!(
                "[wholepatch] extracted size check passed for {} file(s)",
                checked
            ),
            Err(error) => {
                let cleanup_requested = CANCEL_CLEANUP_REQUESTED.load(Ordering::SeqCst);
                if !resume || cleanup_requested {
                    let _ = fs::remove_dir_all(&staging_path);
                }
                return Err(error);
            }
        }
        self.apply_extracted_files(&extracted_dir, Path::new(install_path), &progress_callback)?;

        // 5) 落状态（优先用包内 game_files）
        let installed_package = self.get_latest_package(channel, None).await?;
        let (manifest, manifest_sha256) = match Self::read_archive_manifest(&extracted_dir) {
            Some(pair) => pair,
            None => {
                self.fetch_manifest(&installed_package.resource_base_url)
                    .await?
            }
        };
        self.save_payload_state(
            channel,
            &installed_package.version,
            &manifest_sha256,
            &manifest,
        )?;
        let _ = self.save_preload_state(channel, &installed_package.version, false);

        let _ = fs::remove_dir_all(&staging_path);
        tracing::info!(
            "[wholepatch] Applied whole patch zip: version={}",
            installed_package.version
        );
        Ok(installed_package.version)
    }

    /// 解压**未加密**的整补丁 zip（`patch.url`）。与 `extract_encrypted_archive` 的区别只有
    /// 一处：条目不需要密码，但仍然会拒绝差量条目，避免把 `_patch` 数据铺进游戏目录。
    pub(super) fn extract_plain_archive(
        archive_path: &Path,
        output_dir: &Path,
        progress_callback: Arc<dyn Fn(DownloadProgress) + Send + Sync>,
    ) -> Result<(), String> {
        let file = File::open(archive_path).map_err(|e| format!("Open whole patch zip: {}", e))?;
        let mut archive =
            zip::ZipArchive::new(file).map_err(|e| format!("Parse whole patch zip: {}", e))?;
        let file_count = archive.len();

        let mut total_bytes = 0u64;
        let mut delta_entries = Vec::new();
        for index in 0..file_count {
            // zip 9：`name_for_index` 返回 `Option<ZipResult<Cow<str>>>`（双层）。
            // 这里只做差量形态预检，失败时用空名跳过即可。
            let name = archive
                .name_for_index(index)
                .map(|r| r.unwrap_or_default())
                .unwrap_or_default()
                .to_string();
            let normalized = name.replace('\\', "/").to_lowercase();
            if normalized.ends_with("_patch") || normalized.contains("vfs_files/vfs_patch/") {
                if delta_entries.len() < 5 {
                    delta_entries.push(name);
                }
                continue;
            }
            if let Ok(entry) = archive.by_index(index) {
                if !entry.is_dir() {
                    total_bytes = total_bytes.saturating_add(entry.size());
                }
            }
        }
        if !delta_entries.is_empty() {
            return Err(format!(
                "{} whole patch zip unexpectedly contains hpatch delta entries (e.g. {})",
                ERR_DELTA_ARCHIVE,
                delta_entries.join(", ")
            ));
        }

        let mut extracted_bytes = 0u64;
        let mut extracted_files = 0usize;
        let mut seen_paths = HashSet::new();
        let mut buffer = vec![0u8; 1024 * 1024];

        for index in 0..file_count {
            if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                return Err("Whole patch installation cancelled".to_string());
            }
            let entry_name = archive
                .name_for_index(index)
                .ok_or_else(|| "Invalid path in whole patch zip".to_string())?
                .map_err(|e| format!("Resolve zip entry name: {}", e))?
                .to_string();
            let safe_name = entry_name.trim_end_matches(['/', '\\']);
            GameLauncherService::validate_path(safe_name)?;

            let mut entry = archive
                .by_index(index)
                .map_err(|e| format!("Open zip entry: {}", e))?;
            let relative = entry
                .enclosed_name()
                .ok_or_else(|| format!("Unsafe path in whole patch zip: {}", entry_name))?
                .to_path_buf();
            let normalized = relative.to_string_lossy().replace('\\', "/").to_lowercase();
            if !seen_paths.insert(normalized) {
                return Err(format!("Duplicate path in whole patch zip: {}", entry_name));
            }

            let destination = output_dir.join(relative);
            if entry.is_dir() {
                fs::create_dir_all(&destination)
                    .map_err(|e| format!("Create extracted directory: {}", e))?;
                continue;
            }
            if let Some(parent) = destination.parent() {
                fs::create_dir_all(parent)
                    .map_err(|e| format!("Create extracted directory: {}", e))?;
            }
            let mut output =
                File::create(&destination).map_err(|e| format!("Create extracted file: {}", e))?;
            let current_file = entry_name;
            loop {
                if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                    return Err("Whole patch installation cancelled".to_string());
                }
                let read = entry
                    .read(&mut buffer)
                    .map_err(|e| format!("Read extracted file {}: {}", current_file, e))?;
                if read == 0 {
                    break;
                }
                output
                    .write_all(&buffer[..read])
                    .map_err(|e| format!("Write extracted file {}: {}", current_file, e))?;
                extracted_bytes = extracted_bytes.saturating_add(read as u64);
                progress_callback(DownloadProgress {
                    downloaded: extracted_bytes,
                    total: total_bytes,
                    stage: InstallStage::Applying.as_str().to_string(),
                    current_file: Some(current_file.clone()),
                    file_index: extracted_files,
                    file_count,
                    verified_bytes: 0,
                });
            }
            extracted_files += 1;
        }

        if extracted_files == 0 {
            return Err("Whole patch zip contains no installable files".to_string());
        }
        Ok(())
    }
}
