use super::*;
use super::download::download_single_file;

impl GameLauncherService {
    /// 原子替换：将暂存目录中的文件移动到安装目录
    pub(super) fn apply_staged_files(&self, staging: &Path, target: &Path) -> Result<(), String> {
        // 先把要应用的文件全部收集出来，再并行复制。
        // 原来是「遍历 + 逐个 fs::copy」的单线程串行循环：清单路径动辄上千个文件、
        // 数 GB 数据，单线程跑不满 NVMe 的队列深度。
        let mut files: Vec<(PathBuf, PathBuf)> = Vec::new();
        for entry in WalkDir::new(staging) {
            let entry = entry.map_err(|e| format!("Walk error: {}", e))?;
            if !entry.file_type().is_file() {
                continue;
            }
            let relative = entry
                .path()
                .strip_prefix(staging)
                .map_err(|e| format!("Strip prefix error: {}", e))?
                .to_path_buf();
            files.push((entry.path().to_path_buf(), target.join(relative)));
        }
        if files.is_empty() {
            return Ok(());
        }

        let workers = crate::services::game_launcher_service::MAX_DEPLOY_WORKERS
            .min(files.len().max(1));
        let next = AtomicUsize::new(0);
        let first_error: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);
        let has_error = AtomicBool::new(false);

        std::thread::scope(|scope| {
            for _ in 0..workers {
                scope.spawn(|| loop {
                    if DOWNLOAD_CANCELLED.load(Ordering::Relaxed)
                        || has_error.load(Ordering::Relaxed)
                    {
                        return;
                    }
                    let index = next.fetch_add(1, Ordering::Relaxed);
                    let Some((source, destination)) = files.get(index) else {
                        return;
                    };
                    let result = (|| -> Result<(), String> {
                        if let Some(parent) = destination.parent() {
                            fs::create_dir_all(parent)
                                .map_err(|e| format!("Create dir error: {}", e))?;
                        }
                        fs::copy(source, destination).map_err(|e| {
                            format!("Copy error {}: {}", destination.display(), e)
                        })?;
                        Ok(())
                    })();
                    if let Err(error) = result {
                        has_error.store(true, Ordering::Relaxed);
                        if let Ok(mut slot) = first_error.lock() {
                            if slot.is_none() {
                                *slot = Some(error);
                            }
                        }
                        return;
                    }
                });
            }
        });

        if let Some(error) = first_error.into_inner().unwrap_or(None) {
            return Err(error);
        }
        if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
            return Err("Install cancelled".to_string());
        }
        Ok(())
    }
    // ========== 完整性修复 ==========

    /// 验证游戏文件完整性并修复（多线程校验 + 即时修复）
    pub async fn verify_and_repair(
        &self,
        channel: &GameChannel,
        install_path: &str,
        progress_callback: Arc<dyn Fn(DownloadProgress) + Send + Sync>,
        max_concurrent: usize,
        quick: bool,
        resume: bool,
    ) -> Result<String, String> {
        let max_concurrent = max_concurrent.max(1).min(MAX_CONCURRENCY);
        if self.has_active_operation().await {
            return Err("Another operation is in progress".to_string());
        }
        tracing::info!(
            "[verify] ======== verify_and_repair START ======== channel={:?}, install_path={}, max_concurrent={}, quick={}",
            channel, install_path, max_concurrent, quick
        );

        // 1. 获取远程清单
        tracing::info!("[verify] Step 1: Fetching remote package info...");
        let remote = self.get_latest_package(channel, None).await?;
        tracing::info!(
            "[verify] Remote package: version={}, resource_base_url={}",
            remote.version,
            remote.resource_base_url
        );

        tracing::info!(
            "[verify] Step 2: Fetching manifest from {}/game_files ...",
            remote.resource_base_url
        );
        let (manifest, _) = self.fetch_manifest(&remote.resource_base_url).await?;
        tracing::info!("[verify] Manifest parsed: {} files", manifest.len());
        if manifest.is_empty() {
            tracing::warn!("[verify] WARNING: Manifest is empty! Nothing to verify.");
        }

        let total_verify_bytes: u64 = manifest.iter().map(|e| e.size as u64).sum();
        let file_count = manifest.len();
        let install_dir = Path::new(install_path);

        tracing::info!(
            "[verify] Total expected: {} files, {} bytes ({:.2} MB)",
            file_count,
            total_verify_bytes,
            total_verify_bytes as f64 / 1048576.0
        );

        // 检查安装目录
        if !install_dir.exists() {
            tracing::error!(
                "[verify] ERROR: Install directory does not exist: {}",
                install_path
            );
            return Err(format!(
                "Install directory does not exist: {}",
                install_path
            ));
        }
        tracing::info!("[verify] Install directory exists: {}", install_path);

        // ==================== Phase 1: 检查所有文件 ====================
        tracing::info!(
            "[verify] ======== Phase 1: Check files (quick={}) ========",
            quick
        );
        progress_callback(DownloadProgress {
            downloaded: 0,
            total: total_verify_bytes,
            stage: InstallStage::Verifying.as_str().to_string(),
            current_file: None,
            file_index: 0,
            file_count,
            verified_bytes: 0,
        });

        let checked_count = Arc::new(AtomicUsize::new(0));
        let verified_bytes = Arc::new(AtomicU64::new(0));
        let semaphore = Arc::new(Semaphore::new(max_concurrent));
        let mut check_set = tokio::task::JoinSet::new();

        // 需要修复的文件清单
        let repair_list: Arc<Mutex<Vec<(ManifestFile, String)>>> = Arc::new(Mutex::new(Vec::new()));

        // 后台进度发射器（检查阶段）
        let progress_cb_bg = progress_callback.clone();
        let vb_bg = verified_bytes.clone();
        let cc_bg = checked_count.clone();
        let total_bg = total_verify_bytes;
        let fc_bg = file_count;
        let check_progress_handle = tokio::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_millis(500));
            loop {
                interval.tick().await;
                if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                    break;
                }
                let vb = vb_bg.load(Ordering::Relaxed);
                let cc = cc_bg.load(Ordering::Relaxed);
                // 退出条件要覆盖「按字节」与「按条目」两种量纲：清单里存在 0 字节/未知
                // 长度的条目时 `total_bg` 可能为 0，只有字节条件会让这个任务永远不退出，
                // 一直发同一帧进度。加一条 `cc >= file_count` 兜住，同时也能在全部检查
                // 完成时立刻收尾，不必再等满 500ms。
                let bytes_done = total_bg > 0 && vb >= total_bg;
                let files_done = fc_bg > 0 && cc >= fc_bg;
                if bytes_done || files_done {
                    break;
                }
                progress_cb_bg(DownloadProgress {
                    downloaded: 0,
                    total: total_bg,
                    stage: InstallStage::Verifying.as_str().to_string(),
                    current_file: None,
                    file_index: cc,
                    file_count: fc_bg,
                    verified_bytes: vb,
                });
            }
        });

        tracing::info!(
            "[verify] Spawning {} check tasks (max_concurrent={})...",
            file_count,
            max_concurrent
        );

        for (idx, entry) in manifest.iter().enumerate() {
            let local_path = install_dir.join(&entry.path);
            let entryClone = entry.clone();
            let entry_path = entry.path.clone();
            let entry_md5 = entry.md5.clone();
            let entry_size = entry.size.max(0) as u64;
            let sem = semaphore.clone();
            let vb = verified_bytes.clone();
            let cc = checked_count.clone();
            let rl = repair_list.clone();

            check_set.spawn(async move {
                // **先查取消、再抢 permit**。
                //
                // 原来的顺序是「先 `sem.acquire().await` 再查取消标志」，于是取消之后
                // 剩下的上千个排队任务仍要逐个、按 `verify_threads` 的并发度慢慢放行，
                // 每个都要等自己拿到 permit 才会发现「已经取消了」——用户点了取消，
                // 界面却还要再等几十秒才停，期间硬盘继续狂转。清单有 1600+ 条目时
                // 这段空转非常明显。
                //
                // 现在排队中的任务在被唤醒的第一时间就退出，不再占用 permit，
                // 也不再触发任何 IO。
                if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                    vb.fetch_add(entry_size, Ordering::Relaxed);
                    cc.fetch_add(1, Ordering::Relaxed);
                    return;
                }

                let permit = match sem.acquire().await {
                    Ok(permit) => permit,
                    Err(_) => return, // 信号量已关闭：直接收工
                };
                // 拿到 permit 之前可能已经取消，这里再查一次（排队时间可能很长）
                if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                    drop(permit);
                    tracing::debug!("[verify] Cancelled, skipping {}", entry_path);
                    vb.fetch_add(entry_size, Ordering::Relaxed);
                    cc.fetch_add(1, Ordering::Relaxed);
                    return;
                }
                let _permit = permit;

                // 检查文件是否存在 + 大小（快速模式跳过 MD5）
                let exists = local_path.exists();
                let actual_size = if exists {
                    fs::metadata(&local_path).map(|m| m.len()).unwrap_or(0)
                } else {
                    0
                };

                let size_ok = exists && actual_size == entry_size;

                let md5_ok = if !exists {
                    false
                } else if !size_ok {
                    false
                } else if quick {
                    true // 快速模式跳过 MD5
                } else {
                    let hash_path = local_path.clone();
                    let hash_expected = entry_md5.clone();
                    // 用 `spawn_blocking` 做 MD5：它是 CPU+IO 密集的同步逻辑。
                    //
                    // 注意这里的取消语义：`verify_md5_with_cancel` 每读满一个
                    // `HASH_BUFFER_SIZE`（4 MiB）就查一次取消标志，所以**正在算**的
                    // 文件最迟在读下一块时退出（单块耗时按 1 GB/s 算约 4 ms，
                    // 机械盘上也不到一秒）。
                    //
                    // 真正拖慢取消的从来不是这一层，而是「排队中的任务」：
                    // 早先任务先抢 permit 再查标志，取消后上千个排队任务还要逐个
                    // 被放行一遍（见上面的注释，已修）。这里无需再改成别的执行器。
                    match tokio::task::spawn_blocking(move || {
                        hg_crypto::verify_md5_with_cancel(
                            hash_path.to_str().unwrap_or(""),
                            &hash_expected,
                            Some(&DOWNLOAD_CANCELLED),
                        )
                    })
                    .await
                    {
                        Ok(Ok(true)) => true,
                        Ok(Ok(false)) => {
                            tracing::debug!(
                                "[verify]   MD5 mismatch: {} (expected={}, actual=?)",
                                entry_path,
                                entry_md5
                            );
                            false
                        }
                        Ok(Err(e)) => {
                            tracing::warn!("[verify]   MD5 check error for {}: {}", entry_path, e);
                            false
                        }
                        Err(e) => {
                            tracing::warn!("[verify]   MD5 worker error for {}: {}", entry_path, e);
                            false
                        }
                    }
                };

                let needs_repair = !exists || !size_ok || !md5_ok;

                if needs_repair {
                    let reason = if !exists {
                        "MISSING"
                    } else if !size_ok {
                        &format!(
                            "SIZE_MISMATCH(expected={},actual={})",
                            entry_size, actual_size
                        )
                    } else {
                        "MD5_MISMATCH"
                    };
                    tracing::info!(
                        "[verify]   [{}] NEEDS_REPAIR: {} ({})",
                        idx,
                        entry_path,
                        reason
                    );
                    rl.lock().await.push((entryClone, entry_path));
                } else if idx % 500 == 0 || idx < 5 {
                    tracing::debug!(
                        "[verify]   [{}] OK: {} ({} bytes)",
                        idx,
                        entry_path,
                        entry_size
                    );
                }

                vb.fetch_add(entry_size, Ordering::Relaxed);
                cc.fetch_add(1, Ordering::Relaxed);
            });
        }

        // 等待检查任务收尾。
        //
        // 取消时**不能**再傻等所有任务跑完：`abort_all()` 先把还没开始/正在 await
        // 的任务全部取消，再排空已完成的。这样点取消之后最多等当前正在算的那几个
        // 文件（每个 ≤1 个 4 MiB 块）退出，而不是把上千个任务排队走完。
        tracing::info!("[verify] Waiting for all check tasks to complete...");
        if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
            tracing::info!("[verify] Cancelled: aborting remaining check tasks");
            check_set.abort_all();
        }
        while let Some(result) = check_set.join_next().await {
            if let Err(e) = result {
                // 取消导致的 JoinError(cancelled) 属正常，不必当异常打日志
                if !e.is_cancelled() {
                    tracing::error!("[verify] Check task panicked: {}", e);
                }
            }
        }
        check_progress_handle.abort();

        let total_checked = checked_count.load(Ordering::Relaxed);
        let pending_repair = repair_list.lock().await;

        if DOWNLOAD_CANCELLED.load(Ordering::Acquire) {
            tracing::info!("[verify] Cancelled after phase 1; skipping repair phase");
            return Err("Verification cancelled".to_string());
        }

        tracing::info!(
            "[verify] ======== Phase 1 DONE: {}/{} files checked, {} need repair ========",
            total_checked,
            file_count,
            pending_repair.len()
        );

        if !pending_repair.is_empty() {
            for (entry, path) in pending_repair.iter().take(10) {
                tracing::info!(
                    "[verify]   damaged: {} (size={}, md5={})",
                    path,
                    entry.size,
                    entry.md5
                );
            }
            if pending_repair.len() > 10 {
                tracing::info!(
                    "[verify]   ... and {} more damaged files",
                    pending_repair.len() - 10
                );
            }
        }

        // ==================== Phase 2: 修复有问题的文件 ====================
        // 在 drop 前收集损坏文件名列表
        let damaged_files: Vec<String> = pending_repair.iter().map(|(_, p)| p.clone()).collect();
        let damaged_count = damaged_files.len();

        if pending_repair.is_empty() {
            progress_callback(DownloadProgress {
                downloaded: 0,
                total: total_verify_bytes,
                stage: InstallStage::Completed.as_str().to_string(),
                current_file: None,
                file_index: total_checked,
                file_count,
                verified_bytes: total_verify_bytes,
            });
            tracing::info!("[verify] All files verified OK â€” no repair needed");
            return Ok("All files verified OK".to_string());
        }

        tracing::info!(
            "[verify] ======== Phase 2: Repair {} files ========",
            pending_repair.len()
        );
        let repair_total: u64 = pending_repair
            .iter()
            .map(|(e, _)| e.size.max(0) as u64)
            .sum();
        let repair_count = pending_repair.len();

        progress_callback(DownloadProgress {
            downloaded: 0,
            total: repair_total,
            stage: InstallStage::Repairing.as_str().to_string(),
            current_file: None,
            file_index: 0,
            file_count: repair_count,
            verified_bytes: 0,
        });

        let repaired_count = Arc::new(AtomicUsize::new(0));
        let repaired_bytes = Arc::new(AtomicU64::new(0));
        let sem2 = Arc::new(Semaphore::new(max_concurrent));
        let mut repair_set = tokio::task::JoinSet::new();

        // 后台进度发射器（修复阶段）
        let progress_cb_bg2 = progress_callback.clone();
        let rb_bg = repaired_bytes.clone();
        let rc_bg = repaired_count.clone();
        let rt_bg = repair_total;
        let rpc_bg = repair_count;
        let repair_progress_handle = tokio::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_millis(500));
            loop {
                interval.tick().await;
                if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                    break;
                }
                let rb = rb_bg.load(Ordering::Relaxed);
                let rc = rc_bg.load(Ordering::Relaxed);
                if rb >= rt_bg && rt_bg > 0 {
                    break;
                }
                progress_cb_bg2(DownloadProgress {
                    downloaded: 0,
                    total: rt_bg,
                    stage: InstallStage::Repairing.as_str().to_string(),
                    current_file: None,
                    file_index: rc,
                    file_count: rpc_bg,
                    verified_bytes: rb,
                });
            }
        });

        for (entry, entry_path) in pending_repair.iter() {
            let local_path = install_dir.join(&entry.path);
            let entry_path = entry_path.clone();
            let entry_md5 = entry.md5.clone();
            let entry_size = entry.size.max(0) as u64;
            let resource_url = remote.resource_base_url.clone();
            let sem = sem2.clone();
            let rb = repaired_bytes.clone();
            let rc = repaired_count.clone();
            let client = self.download_client.clone();

            repair_set.spawn(async move {
                // 与检查阶段同理：先查取消，再抢 permit。取消后上千个排队任务
                // 不该再被逐个放行一遍。
                if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                    rb.fetch_add(entry_size, Ordering::Relaxed);
                    rc.fetch_add(1, Ordering::Relaxed);
                    return;
                }
                let permit = match sem.acquire().await {
                    Ok(permit) => permit,
                    Err(_) => return,
                };
                if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                    drop(permit);
                    tracing::debug!("[verify] Repair cancelled, skipping {}", entry_path);
                    rb.fetch_add(entry_size, Ordering::Relaxed);
                    rc.fetch_add(1, Ordering::Relaxed);
                    return;
                }
                let _permit = permit;

                let dest = local_path
                    .parent()
                    .map(|p| p.to_path_buf())
                    .unwrap_or_default();
                let _ = fs::create_dir_all(&dest);
                let dest_file = dest.join(local_path.file_name().unwrap_or_default());
                let dest_str = dest_file.to_string_lossy().to_string();
                let download_url = format!("{}/{}", resource_url, entry_path);
                tracing::info!(
                    "[verify] Repairing: {} -> {} ({} bytes, md5={})",
                    download_url,
                    dest_str,
                    entry_size,
                    entry_md5
                );
                match download_single_file(
                    &client,
                    &download_url,
                    &dest_str,
                    &entry_md5,
                    Arc::new(AtomicU64::new(0)),
                    entry_size,
                    resume,
                )
                .await
                {
                    Ok(()) => {
                        tracing::info!("[verify] Repair OK: {}", entry_path);
                        rc.fetch_add(1, Ordering::Relaxed);
                    }
                    Err(e) => {
                        tracing::error!("[verify] FAILED to repair {}: {}", entry_path, e);
                    }
                }

                rb.fetch_add(entry_size, Ordering::Relaxed);
            });
        }

        drop(pending_repair);

        // 等待修复任务收尾；取消时同样先 abort 再排空
        tracing::info!("[verify] Waiting for all repair tasks to complete...");
        if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
            tracing::info!("[verify] Cancelled: aborting remaining repair tasks");
            repair_set.abort_all();
        }
        while let Some(result) = repair_set.join_next().await {
            if let Err(e) = result {
                if !e.is_cancelled() {
                    tracing::error!("[verify] Repair task panicked: {}", e);
                }
            }
        }
        repair_progress_handle.abort();

        if DOWNLOAD_CANCELLED.load(Ordering::Acquire) {
            tracing::info!("[verify] Cancelled after repair tasks stopped");
            return Err("Verification cancelled".to_string());
        }

        let total_repaired = repaired_count.load(Ordering::Relaxed);

        tracing::info!(
            "[verify] ======== Phase 2 DONE: repaired {}/{} files ========",
            total_repaired,
            repair_count
        );

        // 最终进度
        progress_callback(DownloadProgress {
            downloaded: 0,
            total: total_verify_bytes,
            stage: InstallStage::Completed.as_str().to_string(),
            current_file: None,
            file_index: total_checked,
            file_count,
            verified_bytes: total_verify_bytes,
        });

        tracing::info!(
            "[verify] ======== verify_and_repair END ======== Repaired {} files",
            total_repaired
        );

        // 构建结果：返回 JSON 结构数据，由前端做本地化
        let result = if damaged_count > 0 {
            let ok_count = total_checked.saturating_sub(damaged_count);
            let files: Vec<String> = damaged_files.iter().cloned().collect();
            serde_json::json!({
                "ok": ok_count,
                "failed": damaged_count,
                "repaired": total_repaired,
                "files": files,
            })
            .to_string()
        } else {
            serde_json::json!({
                "ok": total_checked,
                "failed": 0,
                "repaired": 0,
                "files": Vec::<String>::new(),
            })
            .to_string()
        };
        Ok(result)
    }

    // ========== 预下载 ==========
}
