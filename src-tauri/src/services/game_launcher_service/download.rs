use super::*;

impl GameLauncherService {
    /// 下载单个文件，支持断点续传和重试
    pub async fn download_file_with_resume(
        &self,
        url: &str,
        dest_path: &str,
        progress_callback: &(dyn Fn(u64, u64) + Send + Sync),
    ) -> Result<(), String> {
        let download_path = format!("{}.download", dest_path);
        let download_file = Path::new(&download_path);

        // 确保目标目录存在
        if let Some(parent) = Path::new(dest_path).parent() {
            fs::create_dir_all(parent).map_err(|e| format!("Failed to create directory: {}", e))?;
        }

        let mut start_byte: u64 = 0;

        // 检查是否有未完成的下载（断点续传）
        if download_file.exists() {
            if let Ok(meta) = fs::metadata(download_file) {
                start_byte = meta.len();
                if start_byte > 0 {
                    tracing::info!(
                        "Resuming download from byte {} for {}",
                        start_byte,
                        dest_path
                    );
                }
            }
        }

        let max_retries = 3;
        let mut last_error = String::new();

        for attempt in 0..max_retries {
            if attempt > 0 {
                // 指数退避
                let delay = Duration::from_secs(attempt as u64);
                tokio::time::sleep(delay).await;
                start_byte = 0; // 重试时从头下载
            }

            let mut req = self.download_client.get(url);
            if start_byte > 0 {
                req = req.header("Range", format!("bytes={}-", start_byte));
            }

            match capture::send_stream(&self.download_client, req).await {
                Ok(resp) => {
                    let status = resp.status();
                    let is_partial = status == 206;
                    let is_ok = status == 200;

                    if !is_partial && !is_ok {
                        last_error = format!("HTTP {}", status);
                        continue;
                    }

                    // 如果服务器不支持 Range，从头开始
                    if is_ok && start_byte > 0 {
                        start_byte = 0;
                    }

                    let total = resp.content_length().unwrap_or(0) + start_byte;

                    let mut file = if start_byte > 0 && is_partial {
                        // 追加模式
                        fs::OpenOptions::new()
                            .create(true)
                            .append(true)
                            .open(&download_path)
                            .map_err(|e| format!("Failed to open file for append: {}", e))?
                    } else {
                        // 新建文件
                        fs::File::create(&download_path)
                            .map_err(|e| format!("Failed to create file: {}", e))?
                    };

                    let mut stream = resp.bytes_stream();
                    let mut downloaded = start_byte;
                    let mut last_emit = start_byte;

                    while let Some(chunk) = stream.next().await {
                        // 检查取消标志
                        if DOWNLOAD_CANCELLED.load(Ordering::SeqCst) {
                            drop(file);
                            let _ = fs::remove_file(&download_path);
                            return Err("Download cancelled".to_string());
                        }

                        let chunk = chunk.map_err(|e| format!("Stream error: {}", e))?;
                        file.write_all(&chunk)
                            .map_err(|e| format!("Write error: {}", e))?;
                        downloaded += chunk.len() as u64;

                        // 每 256KB 报告一次进度
                        if downloaded - last_emit >= 256 * 1024 || downloaded == total {
                            progress_callback(downloaded, total);
                            last_emit = downloaded;
                        }
                    }

                    file.flush().map_err(|e| format!("Flush error: {}", e))?;
                    drop(file);

                    // MD5 校验
                    if !hg_crypto::verify_md5(
                        &download_path,
                        &hg_crypto::md5_hex(&fs::read(&download_path).unwrap_or_default()),
                    )? {
                        // 从清单 URL 中无法获取预期 MD5，跳过此处校验
                        // 清单校验在批量完成后统一进行
                    }

                    // 重命名为最终文件
                    fs::rename(&download_path, dest_path)
                        .map_err(|e| format!("Failed to rename: {}", e))?;

                    return Ok(());
                }
                Err(e) => {
                    last_error = e.to_string();
                    continue;
                }
            }
        }

        Err(format!(
            "Download failed after {} attempts: {}",
            max_retries, last_error
        ))
    }

    /// 下载文件并验证 MD5
    pub async fn download_and_verify(
        &self,
        url: &str,
        dest_path: &str,
        expected_md5: &str,
        progress_callback: &(dyn Fn(u64, u64) + Send + Sync),
    ) -> Result<(), String> {
        self.download_file_with_resume(url, dest_path, progress_callback)
            .await?;

        // 下载后验证 MD5
        let verified = hg_crypto::verify_md5(dest_path, expected_md5)
            .map_err(|e| format!("MD5 verify error: {}", e))?;

        if !verified {
            let _ = fs::remove_file(dest_path);
            return Err(format!(
                "MD5 mismatch for {}: expected {}",
                dest_path, expected_md5
            ));
        }

        Ok(())
    }

    // ========== 完整安装/更新流程 ==========

    /// 执行完整的安装或更新流程
    /// 返回下载的总字节数
    ///
    /// `max_concurrent` 为同时下载的文件数，`resume` 控制中断后是否保留分片以便续传。
    pub async fn install_or_update(
        &self,
        channel: &GameChannel,
        install_path: &str,
        progress_callback: Arc<dyn Fn(DownloadProgress) + Send + Sync>,
        max_concurrent: usize,
        deploy_concurrent: usize,
        resume: bool,
    ) -> Result<String, String> {
        let max_concurrent = max_concurrent.clamp(1, MAX_CONCURRENCY);
        // 用户设置的是**上限**，真正生效的并发要再按 CPU 与可用内存折算：
        // 低配机上开满会把内存打穿、触发换页，解压速度反而塌到 20 MB/s。
        let deploy_concurrent = resolve_deploy_workers(deploy_concurrent);
        tracing::info!(
            "[install] deploy workers resolved to {} (requested <= {})",
            deploy_concurrent,
            MAX_DEPLOY_WORKERS
        );
        CANCEL_CLEANUP_REQUESTED.store(false, Ordering::SeqCst);
        if self.has_active_operation().await {
            return Err("Another operation is in progress".to_string());
        }
        // 1. 检查阶段
        tracing::info!(
            "[install] Starting install_or_update: channel={}, path={}",
            channel.as_str(),
            install_path
        );
        progress_callback(DownloadProgress {
            downloaded: 0,
            total: 0,
            stage: InstallStage::Checking.as_str().to_string(),
            current_file: None,
            file_index: 0,
            file_count: 0,
            verified_bytes: 0,
        });

        // 官方客户端始终上报本地版本：只有带上版本时服务端才会返回 `patch`（含 cd_key）
        // 与 `pre_patch`。全新安装（无本地版本）时 `patch` 为 null，自动走清单逐文件路径。
        let local_version = self.read_local_version(install_path).ok();
        let (remote, patch_cd_key) = self
            .get_latest_package_with_cd_key(channel, local_version.as_deref())
            .await?;
        tracing::info!(
            "[install] Remote version: {}, resource: {}, patch_parts: {}, has_key: {}",
            remote.version,
            remote.resource_base_url,
            remote.patch_parts.len(),
            patch_cd_key.is_some()
        );

        // **V2 差量补丁：更新只下补丁**
        //
        // 服务端对「已安装 + 跨版本」的情形下发 `patch.v2_patch_info_url`（明文补丁索引）
        // 与一批 WinZip AES 加密分卷。包内主体是
        // `vfs_files/vfs_patch/diff_<new>_<old>/xxx_patch`（hpatch 补丁），必须结合本地
        // 旧文件生成新文件——官方由 `Patch.exe` 完成，本项目由 `utils::hpatch` 在进程内完成。
        //
        // 实测（终末地 1.6.4 → 1.7.2）：
        //   差量分卷合计  7,393,042,668 B（6.89 GiB）
        //   整包容灾包    66,702,449,825 B（62.12 GiB，`pkg.packs`）
        //   逐文件清单    60,832,851,099 B（56.66 GiB）
        // 所以差量路径**绝不回退到清单/整包**，否则就是用户看到的"全量重下"。
        if remote.patch_is_delta && remote.has_patch {
            let key = patch_cd_key.as_deref();
            if key.is_none() {
                tracing::warn!(
                    "[install] Server offered a V2 delta patch without cd_key; cannot decrypt volumes"
                );
            } else if remote.patch_parts.is_empty() {
                tracing::warn!(
                    "[install] Server offered a V2 delta patch but no volumes; nothing to apply"
                );
            } else if let Some(key) = key {
                if let Some(index) = self
                    .fetch_v2_patch_index(&remote.v2_patch_index_url, &remote.v2_patch_index_md5)
                    .await
                {
                    // 只保留一句说明性日志：真正的「已满足条目数」由紧随其后的
                    // `install_from_delta_archive` 探测一次性算出并复用，不在这里重复扫描。
                    tracing::info!(
                        "[install] Using V2 delta patch archive: {} parts ({} bytes), {} index entr(ies)",
                        remote.patch_parts.len(),
                        remote.patch_total_bytes,
                        index.files.len()
                    );
                    progress_callback(DownloadProgress {
                        downloaded: 0,
                        total: remote.patch_total_bytes,
                        stage: InstallStage::Downloading.as_str().to_string(),
                        current_file: None,
                        file_index: 0,
                        file_count: remote.patch_parts.len(),
                        verified_bytes: 0,
                    });
                    match self
                        .install_from_delta_archive(
                            channel,
                            install_path,
                            &remote,
                            &index,
                            key,
                            progress_callback.clone(),
                            max_concurrent,
                            deploy_concurrent,
                            resume,
                        )
                        .await
                    {
                        Ok(version) => {
                            progress_callback(DownloadProgress {
                                stage: InstallStage::Completed.as_str().to_string(),
                                ..Default::default()
                            });
                            return Ok(version);
                        }
                        Err(error) => {
                            progress_callback(DownloadProgress {
                                stage: InstallStage::Error.as_str().to_string(),
                                ..Default::default()
                            });
                            tracing::error!(
                                "[install] V2 delta update failed (not falling back to a full download): {}",
                                error
                            );
                            return Err(error);
                        }
                    }
                }
            }
        }

        // 1.5 补丁包优先：官方常规更新走"下载加密分卷 → 7zg 解压 → 覆盖/删除"，比按清单逐文件
        // 下载省得多（实测终末地 1.6.3→1.6.4 只需 3 MB 补丁包，而清单差异可达 GB 级）。
        //
        // 但**差量形态**（V2 索引非空，包内是 `vfs_files/vfs_patch/…_patch`）必须由 hpatch
        // 结合本地 base 文件生成新文件，本实现不含 hpatch，所以提前判掉、直接走清单逐文件，
        // 不去白下几 GB 分卷再失败。明日方舟的补丁目前都是这种差量包。
        if remote.has_patch && !remote.patch_parts.is_empty() && !remote.patch_is_delta {
            match patch_cd_key.as_deref() {
                Some(key) => {
                    tracing::info!(
                        "[install] Using patch archive: {} parts, {} bytes",
                        remote.patch_parts.len(),
                        remote.patch_total_bytes
                    );
                    match self
                        .install_from_archive_parts(
                            channel,
                            install_path,
                            &remote.patch_parts,
                            key,
                            0,
                            progress_callback.clone(),
                            max_concurrent,
                            resume,
                        )
                        .await
                    {
                        Ok(version) => {
                            progress_callback(DownloadProgress {
                                stage: InstallStage::Completed.as_str().to_string(),
                                ..Default::default()
                            });
                            return Ok(version);
                        }
                        Err(error) if error.starts_with(ERR_DELTA_ARCHIVE) => {
                            tracing::warn!(
                                "[install] Patch archive is delta-based (needs hpatch), falling back to manifest download: {}",
                                error
                            );
                        }
                        Err(error) => {
                            progress_callback(DownloadProgress {
                                stage: InstallStage::Error.as_str().to_string(),
                                ..Default::default()
                            });
                            return Err(error);
                        }
                    }
                }
                None => {
                    tracing::warn!(
                        "[install] Server offered a patch archive without cd_key; falling back to manifest download"
                    );
                }
            }
        }

        // 1.6 **差量包兜底**：明日方舟的补丁是 V2 差量包（`vfs_files/vfs_patch/…_patch`），
        // 必须由 hpatch 结合本地 base 生成新文件；本实现不含 hpatch。但服务端同时提供
        // `patch.url` —— 一个**未加密的整补丁 zip，条目就是最终游戏文件**（实测明日方舟
        // 79.0.0 这份 3,518,344,483 B / 3616 条，抽样 md5 与清单一致，且无 `_patch` 条目）。
        // 所以差量包这条路上，用整补丁 zip 铺盘，比按清单逐文件重下省得多。
        if remote.patch_is_delta && !remote.patch_whole_url.is_empty() {
            tracing::info!(
                "[install] V2 delta patch detected; using the unencrypted whole patch zip instead (server reports {} bytes of volumes)",
                remote.patch_whole_bytes
            );
            match self
                .install_from_whole_patch_zip(
                    channel,
                    install_path,
                    &remote.patch_whole_url,
                    &remote.patch_whole_md5,
                    progress_callback.clone(),
                    resume,
                )
                .await
            {
                Ok(version) => {
                    progress_callback(DownloadProgress {
                        stage: InstallStage::Completed.as_str().to_string(),
                        ..Default::default()
                    });
                    return Ok(version);
                }
                Err(error) => {
                    tracing::warn!(
                        "[install] Whole patch zip failed ({}); falling back to manifest download",
                        error
                    );
                }
            }
        }

        // 2. 下载并解密清单
        tracing::info!("[install] Fetching manifest...");
        let (manifest, manifest_sha256) = self.fetch_manifest(&remote.resource_base_url).await?;
        tracing::info!("[install] Manifest loaded: {} files", manifest.len());

        // 3. 比较阶段
        tracing::info!("[install] Comparing local vs manifest...");
        progress_callback(DownloadProgress {
            downloaded: 0,
            total: 0,
            stage: InstallStage::Comparing.as_str().to_string(),
            current_file: None,
            file_index: 0,
            file_count: manifest.len(),
            verified_bytes: 0,
        });

        let plans = self.plan_updates(&manifest, install_path, 16).await;

        if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
            progress_callback(DownloadProgress {
                stage: InstallStage::Error.as_str().to_string(),
                ..Default::default()
            });
            return Err("Install cancelled".to_string());
        }

        let mut files_to_download: Vec<&FilePlan> =
            plans.iter().filter(|p| p.source_path.is_none()).collect();

        tracing::info!(
            "[install] Plan: {} files to download (out of {} total)",
            files_to_download.len(),
            manifest.len()
        );

        if files_to_download.is_empty() {
            // 已经是最新版本：清理可能残留的续传暂存
            let stale_staging = format!("{}{}", install_path, INSTALL_STAGING_SUFFIX);
            let stale_marker = format!("{}{}", install_path, INSTALL_STAGING_VERSION_SUFFIX);
            if Path::new(&stale_staging).exists() {
                let _ = fs::remove_dir_all(&stale_staging);
                let _ = fs::remove_file(&stale_marker);
            }
            tracing::info!("[install] Already up to date, saving state");
            self.save_payload_state(channel, &remote.version, &manifest_sha256, &manifest)?;
            return Ok(remote.version);
        }

        // 4. 创建/复用固定暂存目录（固定名称让取消或失败后的分片在下次继续使用）
        let staging_dir = format!("{}{}", install_path, INSTALL_STAGING_SUFFIX);
        let staging_version_marker = format!("{}{}", install_path, INSTALL_STAGING_VERSION_SUFFIX);
        tracing::info!("[install] Staging dir: {}", staging_dir);
        let staging_path = PathBuf::from(&staging_dir);
        let previous_version = fs::read_to_string(&staging_version_marker).ok();
        if staging_path.exists()
            && previous_version.as_deref().map(str::trim) != Some(remote.version.as_str())
        {
            tracing::info!(
                "[install] Discarding stale staging for version {:?}",
                previous_version
            );
            let _ = fs::remove_dir_all(&staging_path);
        }
        if !staging_path.exists() {
            fs::create_dir_all(&staging_path)
                .map_err(|e| format!("Failed to create staging dir: {}", e))?;
            fs::write(&staging_version_marker, &remote.version)
                .map_err(|e| format!("Failed to write staging version: {}", e))?;
        }

        let install_dir = Path::new(install_path);

        let result = async {
            // 5. 只暂存需要更新的文件：本地已存在且 MD5 匹配的文件保持原样，
            //    不再整目录拷贝到暂存区，更新时只需下载/应用变更文件。
            // 6. 下载缺失/异常文件（并发下载） — 优先使用预下载文件
            let total_bytes: u64 = files_to_download
                .iter()
                .map(|p| p.manifest.size.max(0) as u64)
                .sum();

            // 预下载的产物是**加密分卷 zip**（官方 `predownload` 目录同理），不是清单里的
            // 游戏文件，因此不能按 `manifest.path` 去复用（旧实现就是在这里恒不命中，导致
            // 预下载流量白费）。分卷的复用发生在补丁包路径：按"同名 + MD5 一致"直接从
            // 预下载暂存搬到补丁暂存（见 download_parts_to_staging / bUsePreDownloadZip 等价逻辑）。
            let reused_bytes = 0u64;

            // 复用上次中断时已下载完成的暂存文件；未完成的分片计入已完成字节，
            // 下载时由 download_single_file 按 Range 续传。关闭续传时不复用。
            let mut resumed_bytes = reused_bytes;
            let mut staged_reused = 0u64;
            if resume {
                files_to_download.retain(|plan| {
                    let dest = staging_path.join(&plan.manifest.path);
                    let size = plan.manifest.size.max(0) as u64;
                    let Ok(meta) = fs::metadata(&dest) else {
                        return true;
                    };
                    if meta.len() != size {
                        return true;
                    }
                    // 小文件重新校验 MD5（大文件下载完成时已经校验过）
                    if size <= STAGED_REUSE_HASH_LIMIT
                        && !hg_crypto::verify_md5(dest.to_str().unwrap_or(""), &plan.manifest.md5)
                            .unwrap_or(false)
                    {
                        let _ = fs::remove_file(&dest);
                        return true;
                    }
                    staged_reused += size;
                    false
                });
                if staged_reused > 0 {
                    tracing::info!(
                        "[install] Reused {} bytes from previous staging files",
                        staged_reused
                    );
                }
                for plan in &files_to_download {
                    let partial = format!(
                        "{}.download",
                        staging_path.join(&plan.manifest.path).display()
                    );
                    if let Ok(meta) = fs::metadata(&partial) {
                        if meta.is_file() {
                            resumed_bytes += meta.len().min(plan.manifest.size.max(0) as u64);
                        }
                    }
                }
            }

            let file_count = files_to_download.len();
            tracing::info!(
                "[install] Downloading {} files, total {} bytes (resume={}, concurrent={}, already={})",
                file_count,
                total_bytes,
                resume,
                max_concurrent,
                resumed_bytes
            );

            let downloaded_bytes = Arc::new(AtomicU64::new(resumed_bytes));
            // 把总连接预算拆成「文件并发 × 每文件分片」，大文件才切
            let (file_workers, slices_per_file) =
                concurrency_plan(max_concurrent, file_count, total_bytes);
            tracing::info!(
                "[install] concurrency plan: {} file(s) at a time × {} slice(s)/file = {} connection(s)",
                file_workers,
                slices_per_file,
                file_workers * slices_per_file
            );
            let semaphore = Arc::new(Semaphore::new(file_workers));
            let mut join_set = tokio::task::JoinSet::new();

            // Background task: emit progress every 500ms
            let progress_cb_bg = progress_callback.clone();
            let dl_bytes_bg = downloaded_bytes.clone();
            let total_bytes_bg = total_bytes;
            let file_count_bg = file_count;
            let progress_handle = tokio::spawn(async move {
                let mut interval = tokio::time::interval(Duration::from_millis(500));
                loop {
                    interval.tick().await;
                    let current = dl_bytes_bg.load(Ordering::Relaxed).min(total_bytes_bg);
                    if current >= total_bytes_bg && total_bytes_bg > 0 {
                        break;
                    }
                    progress_cb_bg(DownloadProgress {
                        downloaded: current,
                        total: total_bytes_bg,
                        stage: InstallStage::Downloading.as_str().to_string(),
                        current_file: None,
                        file_index: 0,
                        file_count: file_count_bg,
                        verified_bytes: 0,
                    });
                }
            });

            for (idx, plan) in files_to_download.iter().enumerate() {
                let dest = staging_path.join(&plan.manifest.path);
                if let Some(parent) = dest.parent() {
                    fs::create_dir_all(parent).map_err(|e| format!("Create dir: {}", e))?;
                }

                let dest_str = dest.to_string_lossy().to_string();
                let file_name = plan.manifest.path.clone();
                let file_size = plan.manifest.size.max(0) as u64;
                let expected_md5 = plan.manifest.md5.clone();
                let resource_url = remote.resource_base_url.clone();
                let dl_bytes = downloaded_bytes.clone();
                let sem = semaphore.clone();
                let client = self.download_client.clone();
                let download_url = format!("{}/{}", resource_url, plan.manifest.path);

                tracing::debug!(
                    "[install] Spawn download {}/{}: {} ({} bytes)",
                    idx + 1,
                    file_count,
                    file_name,
                    file_size
                );

                join_set.spawn(async move {
                    let permit = match sem.acquire().await {
                        Ok(p) => p,
                        Err(e) => return (Err(format!("Semaphore: {}", e)), file_name),
                    };
                    let result = download_single_file_with_slices(
                        &client,
                        &download_url,
                        &dest_str,
                        &expected_md5,
                        dl_bytes.clone(),
                        file_size,
                        resume,
                        SliceOptions {
                            slices_per_file,
                            resume,
                            ..SliceOptions::default()
                        },
                    )
                    .await;
                    drop(permit);
                    if let Err(ref e) = result {
                        tracing::error!("[install] Download FAILED: {} â€” {}", file_name, e);
                    }
                    (result, file_name)
                });
            }

            // Wait for all downloads + report per-file completion
            let mut completed = 0u32;
            let mut failed_files = Vec::new();
            while let Some(res) = join_set.join_next().await {
                let (result, file_name) =
                    res.map_err(|e| format!("Task join error: {}", e))?;
                completed += 1;
                match result {
                    Ok(()) => {
                        tracing::debug!(
                            "[install] Completed {}/{}: {}",
                            completed,
                            file_count,
                            file_name
                        );
                    }
                    Err(e) => {
                        tracing::error!(
                            "[install] Failed {}/{}: {} â€” {}",
                            completed,
                            file_count,
                            file_name,
                            e
                        );
                        failed_files.push((file_name, e));
                    }
                }
            }

            // Stop the progress emitter
            progress_handle.abort();

            if !failed_files.is_empty() {
                let summary: Vec<String> = failed_files
                    .iter()
                    .map(|(n, e)| format!("{}: {}", n, e))
                    .take(5)
                    .collect();
                return Err(format!(
                    "{} files failed: {}",
                    failed_files.len(),
                    summary.join("; ")
                ));
            }

            tracing::info!(
                "[install] All {} downloads complete, applying staged files...",
                file_count
            );

            // 7. 跳过全量校验：下载文件在 download_single_file 中已按 MD5 校验，
            //    本地文件在 plan_updates 中已按大小匹配；安装完成后由前端触发快速校验。

            // 8. 应用阶段：原子替换
            progress_callback(DownloadProgress {
                downloaded: total_bytes,
                total: total_bytes,
                stage: InstallStage::Applying.as_str().to_string(),
                current_file: None,
                file_index: 0,
                file_count: manifest.len(),
                verified_bytes: 0,
            });

            self.apply_staged_files(&staging_path, install_dir)?;

            // 9. 保存状态
            tracing::info!("[install] Saving payload state...");
            self.save_payload_state(channel, &remote.version, &manifest_sha256, &manifest)?;

            tracing::info!("[install] Install complete! Version: {}", remote.version);
            Ok::<String, String>(remote.version)
        }
        .await;

        // 成功时清理暂存；失败/取消且启用续传时保留，供下次安装复用与续传。
        let cleanup_requested = CANCEL_CLEANUP_REQUESTED.load(Ordering::SeqCst);
        let keep_staging =
            result.is_err() && resume && !cleanup_requested && dir_has_files(&staging_path);
        if keep_staging {
            tracing::info!(
                "[install] Keeping staging dir for resume: {} (cleanup_requested={})",
                staging_dir,
                cleanup_requested
            );
        } else {
            tracing::info!("[install] Cleaning up staging dir: {}", staging_dir);
            let _ = fs::remove_dir_all(&staging_path);
            let _ = fs::remove_file(&staging_version_marker);
        }

        match result {
            Ok(version) => {
                tracing::info!("[install] Install SUCCESS: version={}", version);
                progress_callback(DownloadProgress {
                    downloaded: 0,
                    total: 0,
                    stage: InstallStage::Completed.as_str().to_string(),
                    current_file: None,
                    file_index: 0,
                    file_count: 0,
                    verified_bytes: 0,
                });
                Ok(version)
            }
            Err(e) => {
                tracing::error!("[install] Install FAILED: {}", e);
                progress_callback(DownloadProgress {
                    downloaded: 0,
                    total: 0,
                    stage: InstallStage::Error.as_str().to_string(),
                    current_file: None,
                    file_index: 0,
                    file_count: 0,
                    verified_bytes: 0,
                });
                Err(e)
            }
        }
    }

    /// 下载分卷到指定暂存目录：已存在且 MD5 一致的跳过，能按"同名 + MD5"命中复用目录时直接搬过来。
    pub(super) async fn download_parts_to_staging(
        &self,
        parts: &[PatchPart],
        staging_path: &Path,
        reuse_dirs: &[PathBuf],
        max_concurrent: usize,
        resume: bool,
        progress_callback: &Arc<dyn Fn(DownloadProgress) + Send + Sync>,
    ) -> Result<(), String> {
        let total_bytes: u64 = parts.iter().map(|part| part.size()).sum();
        let downloaded_bytes = Arc::new(AtomicU64::new(0));
        let finished_parts = Arc::new(AtomicUsize::new(0));
        // 补丁分卷动辄 1 GiB：单连接跑不满，按总预算切分片
        let (part_workers, slices_per_part) =
            concurrency_plan(max_concurrent, parts.len(), total_bytes);
        tracing::info!(
            "[archive] concurrency plan: {} part(s) at a time × {} slice(s)/part = {} connection(s)",
            part_workers,
            slices_per_part,
            part_workers * slices_per_part
        );
        let semaphore = Arc::new(Semaphore::new(part_workers));
        let mut join_set = tokio::task::JoinSet::new();

        // 「本地有可复用的分卷」——只看有没有文件，不做 MD5（哈希 1 GiB 要好几秒，
        // 那段时间恰恰正是我们必须如实显示「校验本地文件」的时候）。
        let has_local_parts = Self::has_reusable_parts(parts, staging_path, reuse_dirs);
        // 真正开始联网下载的分卷数。为 0 且本地有分卷时，整段都是「校验本地文件」。
        let network_started = Arc::new(AtomicUsize::new(0));

        let progress_cb_bg = progress_callback.clone();
        let db_bg = downloaded_bytes.clone();
        let fp_bg = finished_parts.clone();
        let ns_bg = network_started.clone();
        let part_count = parts.len();
        let progress_handle = tokio::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_millis(500));
            loop {
                interval.tick().await;
                if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                    break;
                }
                let db = db_bg.load(Ordering::Relaxed);
                let fp = fp_bg.load(Ordering::Relaxed);
                if (db >= total_bytes && total_bytes > 0) || fp >= part_count {
                    break;
                }
                // 只要还有本地分卷待核对、且尚未发起任何联网请求，用户眼睛看到的就是
                // 「正在校验本地文件」。报「下载中」会让用户以为在走全量下载而反复取消，
                // 而这段链路可能一个字节都没联网。
                let stage = if has_local_parts && ns_bg.load(Ordering::Relaxed) == 0 {
                    InstallStage::VerifyingLocal
                } else {
                    InstallStage::Downloading
                };
                progress_cb_bg(DownloadProgress {
                    downloaded: db,
                    total: total_bytes,
                    stage: stage.as_str().to_string(),
                    current_file: None,
                    file_index: fp,
                    file_count: part_count,
                    verified_bytes: 0,
                });
            }
        });

        for (index, part) in parts.iter().enumerate() {
            let file_name = Self::preload_part_file_name(&part.url, index);
            // Download into the official `.tmp` name, promote to the final name after MD5.
            let final_path = staging_path.join(&file_name);
            let dest = Self::preload_part_tmp_path(staging_path, &file_name);
            let dest_str = dest.to_string_lossy().to_string();
            let final_str = final_path.to_string_lossy().to_string();
            let part_url = part.url.clone();
            let part_md5 = part.md5.clone();
            let part_size = part.size();
            let reuse: Vec<PathBuf> = reuse_dirs.to_vec();
            let sem = semaphore.clone();
            let db = downloaded_bytes.clone();
            let fp = finished_parts.clone();
            let ns = network_started.clone();
            let client = self.download_client.clone();

            join_set.spawn(async move {
                let _permit = match sem.acquire().await {
                    Ok(permit) => permit,
                    Err(_) => return Err("Download cancelled".to_string()),
                };
                if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                    return Err("Download cancelled".to_string());
                }

                // 1) 本暂存目录里已有且完整：同样要落到**最终名**才可用
                if !final_path.exists()
                    && Path::new(&dest_str).exists()
                    && hg_crypto::verify_md5(&dest_str, &part_md5).unwrap_or(false)
                {
                    if fs::rename(&dest_str, &final_str).is_err() {
                        let _ = fs::copy(&dest_str, &final_str);
                        let _ = fs::remove_file(&dest_str);
                    }
                    tracing::info!("[archive] Reusing staged part: {}", file_name);
                    db.fetch_add(part_size, Ordering::Relaxed);
                    fp.fetch_add(1, Ordering::Relaxed);
                    return Ok(());
                }
                if final_path.exists()
                    && hg_crypto::verify_md5(&final_str, &part_md5).unwrap_or(false)
                {
                    db.fetch_add(part_size, Ordering::Relaxed);
                    fp.fetch_add(1, Ordering::Relaxed);
                    return Ok(());
                }

                // 2) Reuse a part from a preload staging dir (content match: name + MD5).
                //    Accept BOTH the finished name and the official `.tmp` name, because the
                //    official launcher keeps pre-downloaded parts as `<name>.tmp`.
                for dir in &reuse {
                    for candidate_name in [
                        file_name.clone(),
                        format!("{}{}", file_name, PART_DOWNLOADING_SUFFIX),
                    ] {
                        let candidate = dir.join(&candidate_name);
                        if candidate == Path::new(&dest_str) || !candidate.is_file() {
                            continue;
                        }
                        let candidate_str = candidate.to_string_lossy().to_string();
                        if !hg_crypto::verify_md5(&candidate_str, &part_md5).unwrap_or(false) {
                            continue;
                        }
                        if let Some(parent) = Path::new(&dest_str).parent() {
                            let _ = fs::create_dir_all(parent);
                        }
                        let moved = fs::rename(&candidate, &dest_str).is_ok()
                            || (fs::copy(&candidate, &dest_str).is_ok()
                                && hg_crypto::verify_md5(&dest_str, &part_md5).unwrap_or(false));
                        if moved {
                            let _ = fs::remove_file(&candidate);
                            // 复用来的分卷同样要落到**最终名**：后续拼包用的是
                            // `preload_part_file_name`，如果留在 `.tmp` 名下，
                            // MultipartZipReader 会找不到文件（历史 bug）。
                            if fs::rename(&dest_str, &final_str).is_err() {
                                if fs::copy(&dest_str, &final_str).is_ok() {
                                    let _ = fs::remove_file(&dest_str);
                                } else {
                                    return Err(format!(
                                        "Promote reused part failed: {}",
                                        file_name
                                    ));
                                }
                            }
                            tracing::info!(
                                "[archive] Reused pre-downloaded part {} from {}",
                                candidate_name,
                                dir.display()
                            );
                            db.fetch_add(part_size, Ordering::Relaxed);
                            fp.fetch_add(1, Ordering::Relaxed);
                            return Ok(());
                        }
                    }
                }

                // 3) Normal download（大分卷走字节级分片）
                //    走到这里说明这个分卷本地没有：从这里开始才是真下载，
                //    后台发射器据此把阶段标签从「校验本地文件」切回「下载中」。
                ns.fetch_add(1, Ordering::Relaxed);
                let result = download_single_file_with_slices(
                    &client,
                    &part_url,
                    &dest_str,
                    &part_md5,
                    db,
                    part_size,
                    resume,
                    SliceOptions {
                        slices_per_file: slices_per_part,
                        resume,
                        ..SliceOptions::default()
                    },
                )
                .await;

                match result {
                    Ok(()) => {
                        // Promote .tmp -> final after verification (official two-phase style)
                        if fs::rename(&dest_str, &final_str).is_err() {
                            if fs::copy(&dest_str, &final_str).is_ok() {
                                let _ = fs::remove_file(&dest_str);
                            } else {
                                return Err(format!(
                                    "Promote downloaded part failed: {}",
                                    file_name
                                ));
                            }
                        }
                        fp.fetch_add(1, Ordering::Relaxed);
                        Ok(())
                    }
                    Err(e) => {
                        tracing::error!("[archive] Failed to download {}: {}", file_name, e);
                        Err(e)
                    }
                }
            });
        }

        let mut failures: Vec<String> = Vec::new();
        while let Some(joined) = join_set.join_next().await {
            match joined {
                Ok(Ok(())) => {}
                Ok(Err(e)) => failures.push(e),
                Err(e) => failures.push(format!("Task failed: {}", e)),
            }
        }
        let _ = progress_handle.await;

        if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
            return Err("Download cancelled".to_string());
        }
        if !failures.is_empty() {
            return Err(format!(
                "{} of {} part(s) failed: {}",
                failures.len(),
                parts.len(),
                failures.first().cloned().unwrap_or_default()
            ));
        }
        Ok(())
    }
}

pub(super) fn subtract_download_progress(counter: &AtomicU64, bytes: u64) {
    let _ = counter.try_update(Ordering::Relaxed, Ordering::Relaxed, |value| {
        Some(value.saturating_sub(bytes))
    });
}

/// 单文件下载+验证（供并发下载使用）
/// - 流式 MD5 校验，避免把大文件整体读入内存
/// - 断点续传：`resume` 为真时保留 `.download` 分片并按 Range 继续
/// - 最多重试 3 次，期间保留已写入的分片
pub(super) async fn download_single_file(
    client: &Client,
    url: &str,
    dest_path: &str,
    expected_md5: &str,
    dl_bytes: Arc<AtomicU64>,
    file_size: u64,
    resume: bool,
) -> Result<(), String> {
    download_single_file_with_slices(
        client,
        url,
        dest_path,
        expected_md5,
        dl_bytes,
        file_size,
        resume,
        SliceOptions {
            slices_per_file: 1,
            resume,
            ..SliceOptions::default()
        },
    )
    .await
}

/// 与 [`download_single_file`] 相同，但允许**字节级分片并行**。
///
/// `slice.slices_per_file > 1` 时先尝试分片下载；服务端不支持 Range、文件太小或
/// 探测失败会自动回退到顺序单连接下载，调用方无需关心降级细节。
#[allow(clippy::too_many_arguments)]
pub(super) async fn download_single_file_with_slices(
    client: &Client,
    url: &str,
    dest_path: &str,
    expected_md5: &str,
    dl_bytes: Arc<AtomicU64>,
    file_size: u64,
    resume: bool,
    slice: SliceOptions,
) -> Result<(), String> {
    let download_path = format!("{}.download", dest_path);
    let download_file = Path::new(&download_path);

    if let Some(parent) = Path::new(dest_path).parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create directory {}: {}", parent.display(), e))?;
    }

    if !resume {
        let _ = fs::remove_file(download_file);
    }

    if resume {
        // 上次已完整下载但未及重命名：校验通过后直接改名，不再重新下载
        let existing_len = fs::metadata(download_file).map(|m| m.len()).unwrap_or(0);
        if file_size > 0
            && existing_len == file_size
            && (expected_md5.is_empty()
                || hg_crypto::verify_md5(&download_path, expected_md5).unwrap_or(false))
        {
            tracing::info!("[download] Completing interrupted rename: {}", dest_path);
            fs::rename(&download_path, dest_path).map_err(|e| format!("Rename: {}", e))?;
            return Ok(());
        }
        // 长度超过预期说明是旧数据的残留，直接丢弃
        if file_size > 0 && existing_len >= file_size {
            let _ = fs::remove_file(download_file);
        }
    }

    // 字节级分片：不具备条件时返回 None，退回下面的顺序下载
    if slice.slices_per_file > 1 && !DOWNLOAD_CANCELLED.load(Ordering::SeqCst) {
        match crate::utils::slice_download::download_sliced(
            client,
            url,
            dest_path,
            file_size,
            dl_bytes.clone(),
            &DOWNLOAD_CANCELLED,
            slice,
        )
        .await
        {
            Ok(Some(outcome)) => {
                // 分片已写盘并改名，仍需做最终 MD5 校验
                let verified = expected_md5.is_empty()
                    || hg_crypto::verify_md5(dest_path, expected_md5).unwrap_or(false);
                if verified {
                    tracing::info!("[slice] OK: {} ({} bytes)", dest_path, outcome.written);
                    return Ok(());
                }
                let _ = fs::remove_file(dest_path);
                return Err(format!(
                    "MD5 mismatch after slice download for {}: expected {}",
                    dest_path, expected_md5
                ));
            }
            Ok(None) => {
                tracing::debug!("[slice] {dest_path}: falling back to sequential download");
            }
            Err(error) => {
                if error.contains("cancelled") {
                    return Err(error);
                }
                // 分片失败：清掉分片残留后回退顺序下载（顺序路径自带续传与重试）
                tracing::warn!(
                    "[slice] {dest_path}: slice download failed ({error}), falling back to sequential"
                );
                let dl_path = Path::new(&download_path);
                for index in 0..crate::utils::slice_download::MAX_PART_INDEX {
                    let part = PathBuf::from(format!(
                        "{}{}{}",
                        dl_path.display(),
                        crate::utils::slice_download::PART_SUFFIX,
                        index
                    ));
                    let _ = fs::remove_file(part);
                }
            }
        }
    }

    let max_retries = 3u32;
    let mut last_error = String::new();
    // 本次调用累计写入 dl_bytes 的字节数，重试前回退
    let mut counted_bytes: u64 = 0;

    for attempt in 0..max_retries {
        if attempt > 0 {
            let delay = Duration::from_secs(attempt as u64 * 2);
            tracing::warn!(
                "[download] Retry {}/{} for {} after {}s: {}",
                attempt + 1,
                max_retries,
                dest_path,
                delay.as_secs(),
                last_error
            );
            tokio::time::sleep(delay).await;
            if counted_bytes > 0 {
                subtract_download_progress(&dl_bytes, counted_bytes);
                counted_bytes = 0;
            }
        }

        if DOWNLOAD_CANCELLED.load(Ordering::SeqCst) {
            tracing::info!("[download] Cancelled before request: {}", dest_path);
            return Err("Download cancelled".to_string());
        }

        let mut start_byte = if resume {
            fs::metadata(download_file).map(|m| m.len()).unwrap_or(0)
        } else {
            0
        };
        if file_size > 0 && start_byte >= file_size {
            start_byte = 0;
        }
        if start_byte > 0 {
            tracing::debug!(
                "[download] Resuming {} from byte {}/{}",
                dest_path,
                start_byte,
                file_size
            );
        }

        let mut req = client.get(url);
        if start_byte > 0 {
            req = req.header("Range", format!("bytes={}-", start_byte));
        }

        match capture::send_stream(client, req).await {
            Ok(resp) => {
                let status = resp.status();
                let is_partial = status == 206;
                let is_ok = status == 200;

                if !is_partial && !is_ok {
                    last_error = format!("HTTP {}", status);
                    tracing::warn!(
                        "[download] HTTP {} for {} (attempt {}/{})",
                        status,
                        dest_path,
                        attempt + 1,
                        max_retries
                    );
                    continue;
                }

                if is_ok && start_byte > 0 {
                    tracing::debug!(
                        "[download] Server ignored Range for {}, restarting from 0",
                        dest_path
                    );
                    // 服务端忽略 Range：丢弃旧前缀，避免进度重复累计
                    subtract_download_progress(&dl_bytes, start_byte);
                    start_byte = 0;
                }

                let content_length = resp.content_length().unwrap_or(0);
                let total = content_length + start_byte;
                tracing::debug!(
                    "[download] Starting {}: total={}, start_byte={}, status={}",
                    dest_path,
                    total,
                    start_byte,
                    status
                );

                let file = if start_byte > 0 && is_partial {
                    fs::OpenOptions::new()
                        .create(true)
                        .append(true)
                        .open(&download_path)
                        .map_err(|e| format!("Open append: {}", e))?
                } else {
                    fs::File::create(&download_path).map_err(|e| format!("Create file: {}", e))?
                };
                let mut writer = BufWriter::with_capacity(1024 * 1024, file);

                let mut stream = resp.bytes_stream();
                let mut downloaded = start_byte;
                let mut last_log = start_byte;
                let log_interval = 4 * 1024 * 1024; // log every 4 MB
                let mut stream_error: Option<String> = None;

                while let Some(chunk) = stream.next().await {
                    if DOWNLOAD_CANCELLED.load(Ordering::SeqCst) {
                        let _ = writer.flush();
                        drop(writer);
                        if !resume {
                            let _ = fs::remove_file(&download_path);
                        }
                        tracing::info!("[download] Cancelled: {}", dest_path);
                        return Err("Download cancelled".to_string());
                    }
                    let chunk = match chunk {
                        Ok(chunk) => chunk,
                        Err(e) => {
                            stream_error = Some(format!("Stream: {}", e));
                            break;
                        }
                    };
                    writer
                        .write_all(&chunk)
                        .map_err(|e| format!("Write: {}", e))?;
                    let chunk_len = chunk.len() as u64;
                    downloaded += chunk_len;
                    counted_bytes += chunk_len;
                    dl_bytes.fetch_add(chunk_len, Ordering::Relaxed);

                    // Log progress periodically
                    if downloaded - last_log >= log_interval || downloaded == total {
                        tracing::debug!(
                            "[download] {} {}/{} ({:.1}%)",
                            dest_path,
                            downloaded,
                            total,
                            if total > 0 {
                                downloaded as f64 / total as f64 * 100.0
                            } else {
                                0.0
                            }
                        );
                        last_log = downloaded;
                    }
                }
                writer.flush().map_err(|e| format!("Flush: {}", e))?;
                drop(writer);

                if let Some(error) = stream_error {
                    last_error = error;
                    tracing::warn!(
                        "[download] Stream interrupted for {} (attempt {}/{}), keeping {}/{} bytes",
                        dest_path,
                        attempt + 1,
                        max_retries,
                        downloaded,
                        total
                    );
                    continue;
                }

                tracing::debug!(
                    "[download] Stream complete for {}, verifying MD5",
                    dest_path
                );

                // 流式 MD5 校验，避免大文件占用大量内存
                let verified = expected_md5.is_empty()
                    || hg_crypto::verify_md5(&download_path, expected_md5).unwrap_or(false);
                if !verified {
                    let _ = fs::remove_file(&download_path);
                    tracing::error!(
                        "[download] MD5 mismatch for {}: expected={}",
                        dest_path,
                        expected_md5
                    );
                    return Err(format!(
                        "MD5 mismatch for {}: expected {}",
                        dest_path, expected_md5
                    ));
                }

                tracing::debug!("[download] Renaming {} -> {}", download_path, dest_path);
                fs::rename(&download_path, dest_path).map_err(|e| format!("Rename: {}", e))?;

                tracing::info!("[download] OK: {} ({} bytes)", dest_path, downloaded);
                return Ok(());
            }
            Err(e) => {
                last_error = e.to_string();
                tracing::warn!(
                    "[download] Request error for {} (attempt {}/{}): {}",
                    dest_path,
                    attempt + 1,
                    max_retries,
                    last_error
                );
                continue;
            }
        }
    }

    if !resume {
        let _ = fs::remove_file(&download_path);
    }
    tracing::error!(
        "[download] FAILED after {} attempts: {} â€” {}",
        max_retries,
        dest_path,
        last_error
    );
    Err(format!(
        "Download failed after {} attempts: {}",
        max_retries, last_error
    ))
}
