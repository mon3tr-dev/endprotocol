use super::*;
use super::download::download_single_file;

impl GameLauncherService {
    /// 预下载游戏更新资源
    pub async fn preload_download(
        &self,
        channel: &GameChannel,
        install_path: &str,
        progress_callback: Arc<dyn Fn(DownloadProgress) + Send + Sync>,
        max_concurrent: usize,
        resume: bool,
        remote_package: Option<RemotePackage>,
    ) -> Result<String, String> {
        CANCEL_CLEANUP_REQUESTED.store(false, Ordering::SeqCst);
        // 1. 读取本地版本（接口只在上报本地版本时返回 pre_patch）
        let local_version = self.read_local_version(install_path).ok();

        // Reuse package metadata already fetched by install_preload.
        let remote = match remote_package {
            Some(remote) => remote,
            None => {
                self.get_latest_package_with_cd_key(channel, local_version.as_deref())
                    .await?
                    .0
            }
        };

        let preload_version = remote
            .preload_version
            .clone()
            .ok_or_else(|| "No preload package available".to_string())?;

        if remote.preload_parts.is_empty() {
            return Err("No preload package available".to_string());
        }

        if local_version.as_deref() == Some(preload_version.as_str()) {
            progress_callback(DownloadProgress {
                downloaded: 0,
                total: 0,
                stage: InstallStage::Completed.as_str().to_string(),
                current_file: None,
                file_index: 0,
                file_count: 0,
                verified_bytes: 0,
            });
            return Ok(format!("Already at version {}", preload_version));
        }

        let parts = remote.preload_parts;
        let part_count = parts.len();
        let total_bytes = remote.preload_total_bytes;

        tracing::info!(
            "[preload] Starting preload: version={}, {} parts, {} bytes",
            preload_version,
            part_count,
            total_bytes
        );

        // 3. 开始下载阶段：复用同版本暂存以支持续传。
        progress_callback(DownloadProgress {
            downloaded: 0,
            total: total_bytes,
            stage: InstallStage::Preloading.as_str().to_string(),
            current_file: None,
            file_index: 0,
            file_count: part_count,
            verified_bytes: 0,
        });

        // Official layout: <InstallRoot>\launcher_tmp\<GameUUID>\preload
        // Same version => reuse (keep downloaded parts for resume); changed => wipe + recreate.
        let staging_path =
            Self::prepare_official_preload_dir(channel, install_path, &preload_version)?;
        tracing::info!(
            "[preload] Using official preload dir: {}",
            staging_path.display()
        );
        // 5. 并发下载所有分卷（download_single_file 内部完成单卷 MD5 校验与断点续传）
        let downloaded_bytes = Arc::new(AtomicU64::new(0));
        let finished_parts = Arc::new(AtomicUsize::new(0));
        let semaphore = Arc::new(Semaphore::new(max_concurrent.clamp(1, MAX_CONCURRENCY)));
        let mut join_set = tokio::task::JoinSet::new();

        // 后台进度发射器
        let progress_cb_bg = progress_callback.clone();
        let db_bg = downloaded_bytes.clone();
        let fp_bg = finished_parts.clone();
        let total_bg = total_bytes;
        let pc_bg = part_count;
        let progress_handle = tokio::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_millis(500));
            loop {
                interval.tick().await;
                if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                    break;
                }
                let db = db_bg.load(Ordering::Relaxed);
                let fp = fp_bg.load(Ordering::Relaxed);
                if (db >= total_bg && total_bg > 0) || fp >= pc_bg {
                    break;
                }
                progress_cb_bg(DownloadProgress {
                    downloaded: db,
                    total: total_bg,
                    stage: InstallStage::Preloading.as_str().to_string(),
                    current_file: None,
                    file_index: fp,
                    file_count: pc_bg,
                    verified_bytes: 0,
                });
            }
        });

        for (index, part) in parts.iter().enumerate() {
            let file_name = Self::preload_part_file_name(&part.url, index);
            // Download into the official `.tmp` name; we only rename to the final name
            // after MD5 passes, so an interrupted run can never leave a "looks complete"
            // part behind. The official launcher behaves the same way.
            let final_path = staging_path.join(&file_name);
            let dest = Self::preload_part_tmp_path(&staging_path, &file_name);
            let dest_str = dest.to_string_lossy().to_string();
            let final_str = final_path.to_string_lossy().to_string();
            let part_url = part.url.clone();
            let part_md5 = part.md5.clone();
            let part_size = part.size();
            let sem = semaphore.clone();
            let db = downloaded_bytes.clone();
            let fp = finished_parts.clone();
            let client = self.download_client.clone();

            join_set.spawn(async move {
                let _permit = match sem.acquire().await {
                    Ok(permit) => permit,
                    Err(_) => return Err("Download cancelled".to_string()),
                };

                if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                    return Err("Download cancelled".to_string());
                }

                // (a) Already finished by us (no .tmp suffix) and MD5 matches
                if Path::new(&final_str).exists()
                    && hg_crypto::verify_md5(&final_str, &part_md5).unwrap_or(false)
                {
                    tracing::info!("[preload] Reusing completed part: {}", file_name);
                    db.fetch_add(part_size, Ordering::Relaxed);
                    fp.fetch_add(1, Ordering::Relaxed);
                    return Ok(());
                }

                // (b) The OFFICIAL launcher leaves parts as `<name>.tmp` in preload/.
                //     If such a file matches by MD5, adopt it instead of re-downloading.
                if Path::new(&dest_str).exists()
                    && hg_crypto::verify_md5(&dest_str, &part_md5).unwrap_or(false)
                {
                    if fs::rename(&dest_str, &final_str).is_ok() {
                        tracing::info!(
                            "[preload] Adopted official pre-downloaded part: {}",
                            file_name
                        );
                        db.fetch_add(part_size, Ordering::Relaxed);
                        fp.fetch_add(1, Ordering::Relaxed);
                        return Ok(());
                    }
                }

                // (c) Normal download into the .tmp name
                let result = download_single_file(
                    &client, &part_url, &dest_str, &part_md5, db, part_size, resume,
                )
                .await;

                match result {
                    Ok(()) => {
                        // Promote .tmp -> final only after verification
                        if fs::rename(&dest_str, &final_str).is_err() {
                            let copied = fs::copy(&dest_str, &final_str).is_ok();
                            if copied {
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
                        tracing::error!("[preload] Failed to download {}: {}", file_name, e);
                        Err(e)
                    }
                }
            });
        }

        // 等待所有分卷下载完成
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
            progress_callback(DownloadProgress {
                downloaded: 0,
                total: 0,
                stage: InstallStage::Error.as_str().to_string(),
                current_file: None,
                file_index: 0,
                file_count: 0,
                verified_bytes: 0,
            });
            // 启用续传且未要求清理时保留已下载分卷，下次预下载可继续
            if !resume || CANCEL_CLEANUP_REQUESTED.load(Ordering::SeqCst) {
                let _ = fs::remove_dir_all(&staging_path);
            } else {
                tracing::info!(
                    "[preload] Keeping staging for resume after cancel: {}",
                    staging_path.display()
                );
            }
            return Err("Download cancelled".to_string());
        }

        // 6. 有分卷下载/校验失败：保留已下载分卷以备续传，但不标记为已完成
        if !failures.is_empty() {
            let _ = self.save_preload_state(channel, &preload_version, false);
            progress_callback(DownloadProgress {
                downloaded: 0,
                total: 0,
                stage: InstallStage::Error.as_str().to_string(),
                current_file: None,
                file_index: 0,
                file_count: 0,
                verified_bytes: 0,
            });
            tracing::error!(
                "[preload] {} of {} part(s) failed, first error: {}",
                failures.len(),
                part_count,
                failures.first().cloned().unwrap_or_default()
            );
            return Err(format!(
                "Preload failed for {}/{} part(s): {}",
                failures.len(),
                part_count,
                failures.first().cloned().unwrap_or_default()
            ));
        }

        // 7. 保存预下载状态
        self.save_preload_state(channel, &preload_version, true)?;

        // 最终进度
        progress_callback(DownloadProgress {
            downloaded: total_bytes,
            total: total_bytes,
            stage: InstallStage::Completed.as_str().to_string(),
            current_file: None,
            file_index: part_count,
            file_count: part_count,
            verified_bytes: total_bytes,
        });

        tracing::info!(
            "[preload] Preload completed: version={}, {} parts, {} bytes",
            preload_version,
            part_count,
            total_bytes
        );
        Ok(format!(
            "Preload completed: {} ({} parts, {} bytes)",
            preload_version, part_count, total_bytes
        ))
    }

    /// 安装官方预下载补丁：下载 `pre_patch` 分卷、解密解压并应用到安装目录。
    ///
    /// 与官方（Games.exe）一致：`pre_patch` 只负责**提前下载分卷**；真正"应用"必须拿到
    /// `patch.cd_key`（`pre_patch` 对象里没有密钥字段），因此这里要求密钥非空。
    pub async fn install_preload(
        &self,
        channel: &GameChannel,
        install_path: &str,
        progress_callback: Arc<dyn Fn(DownloadProgress) + Send + Sync>,
        max_concurrent: usize,
        resume: bool,
    ) -> Result<String, String> {
        if self.has_active_operation().await {
            return Err("Another operation is in progress".to_string());
        }

        let local_version = self.read_local_version(install_path).ok();
        let (remote, cd_key) = self
            .get_latest_package_with_cd_key(channel, local_version.as_deref())
            .await?;

        // 优先用 pre_patch 分卷；正式发版后 pre_patch 会被撤下，此时退回 patch 分卷
        // （两者在官方客户端里走的是同一条"下载分卷→7zg 解压"链路）。
        let (parts, expanded_bytes, target_version) =
            if remote.has_preload && !remote.preload_parts.is_empty() {
                let version = remote
                    .preload_version
                    .clone()
                    .filter(|version| !version.is_empty())
                    .ok_or_else(|| "No preload package available".to_string())?;
                (
                    remote.preload_parts.clone(),
                    remote.preload_expanded_bytes,
                    version,
                )
            } else if remote.has_patch && !remote.patch_parts.is_empty() {
                (remote.patch_parts.clone(), 0u64, remote.version.clone())
            } else {
                return Err("No preload package available".to_string());
            };

        if local_version.as_deref() == Some(target_version.as_str()) {
            return Err(format!(
                "Preload version {} is already installed",
                target_version
            ));
        }

        let cd_key = cd_key.ok_or_else(|| {
            "Preload package cannot be installed: no decryption key (patch.cd_key)".to_string()
        })?;

        // **V2 差量包必须走 hpatch 链路**，不能按「整文件包」解密铺盘。
        //
        // 预下载分卷与正式 `patch.patches` 是同一批文件：差量形态下包内是
        // `vfs_files/vfs_patch/*_patch`（hpatch 补丁数据），直接铺盘等于把补丁当游戏文件写进去，
        // 必须由 `install_from_delta_archive` 结合本地 base 生成新文件。
        //
        // 早期实现没有这条分支，于是「预下载完成后点安装」必然失败，还让用户「改用更新」——
        // 而更新（`install_or_update`）走的就是同一个 `install_from_delta_archive`。
        // 分卷此时已经在 `preload` 目录里，V2 路径会按「同名 + MD5」复用，**不会重新下载**。
        if remote.patch_is_delta {
            let index = self
                .fetch_v2_patch_index(&remote.v2_patch_index_url, &remote.v2_patch_index_md5)
                .await
                .ok_or_else(|| {
                    "Preload package is a V2 delta patch, but its patch index (patch.json) \
                     could not be downloaded or verified"
                        .to_string()
                })?;

            tracing::info!(
                "[preload] Delta preload detected; applying via hpatch path ({} index entries)",
                index.files.len()
            );

            // 按 CPU 与可用内存折算，而不是无条件开满 128：
            // 低配机上开满会把内存打穿、触发换页，解压速度反而塌到 20 MB/s。
            let deploy_workers = crate::services::game_launcher_service::resolve_deploy_workers(
                crate::services::game_launcher_service::MAX_DEPLOY_WORKERS,
            );
            tracing::info!("[preload] delta deploy workers resolved to {}", deploy_workers);
            return match self
                .install_from_delta_archive(
                    channel,
                    install_path,
                    &remote,
                    &index,
                    &cd_key,
                    progress_callback.clone(),
                    max_concurrent,
                    deploy_workers,
                    resume,
                )
                .await
            {
                Ok(version) => {
                    progress_callback(DownloadProgress {
                        stage: InstallStage::Completed.as_str().to_string(),
                        ..Default::default()
                    });
                    Ok(version)
                }
                Err(error) => {
                    progress_callback(DownloadProgress {
                        stage: InstallStage::Error.as_str().to_string(),
                        ..Default::default()
                    });
                    Err(error)
                }
            };
        }

        // 预下载阶段不要提前把"完成"态抛给前端，等整体应用成功后再发
        let download_progress = progress_callback.clone();
        let inner_progress = Arc::new(move |progress: DownloadProgress| {
            if progress.stage != InstallStage::Completed.as_str() {
                download_progress(progress);
            }
        });

        let result = self
            .install_from_archive_parts(
                channel,
                install_path,
                &parts,
                &cd_key,
                expanded_bytes,
                inner_progress,
                max_concurrent,
                resume,
            )
            .await;

        match result {
            Ok(version) => {
                progress_callback(DownloadProgress {
                    stage: InstallStage::Completed.as_str().to_string(),
                    ..Default::default()
                });
                Ok(version)
            }
            // 差量包已经在上面的 `patch_is_delta` 分支走 hpatch 链路了，正常不会再到
            // 这里。只有「服务端没标差量、包内却确实是 `_patch` 条目」这种元数据不一致
            // 才会命中——此时给出可读提示，而不是把内部前缀 `DELTA_ARCHIVE:` 泄漏到界面。
            Err(error) if error.starts_with(ERR_DELTA_ARCHIVE) => {
                progress_callback(DownloadProgress {
                    stage: InstallStage::Error.as_str().to_string(),
                    ..Default::default()
                });
                tracing::warn!("[preload] archive is delta-shaped but was not flagged as delta: {error}");
                Err(
                    "This preload package turned out to be a delta patch, but the server did \
                     not flag it as one. Use Update to apply it."
                        .to_string(),
                )
            }
            Err(error) => {
                progress_callback(DownloadProgress {
                    stage: InstallStage::Error.as_str().to_string(),
                    ..Default::default()
                });
                Err(error)
            }
        }
    }

    /// 核心链路：**加密分卷 → 解密解压 → 应用**（预下载安装与版本补丁共用）。
    ///
    /// 复现的官方行为：
    /// - 分卷下载后逐卷 MD5 校验（官方 `Retry times` / 失败整卷重下）；
    /// - 用 `7zg.exe x -y -o"…" "<分卷>" -p"<cd_key>"` 等价的解密解压（Games.exe `CDecompressAssist::Start`）；
    /// - 解压产物先落暂存，再按"控制文件不落盘 + delete_files.txt 删除旧文件 + 原子替换"应用；
    /// - 正式更新时会优先复用预下载暂存里同名同 MD5 的分卷（等价官方 `bUsePreDownloadZip`）。
    #[allow(clippy::too_many_arguments)]
    pub(super) async fn install_from_archive_parts(
        &self,
        channel: &GameChannel,
        install_path: &str,
        parts: &[PatchPart],
        cd_key: &str,
        expanded_bytes: u64,
        progress_callback: Arc<dyn Fn(DownloadProgress) + Send + Sync>,
        max_concurrent: usize,
        resume: bool,
    ) -> Result<String, String> {
        if parts.is_empty() {
            return Err("No archive parts available".to_string());
        }
        CANCEL_CLEANUP_REQUESTED.store(false, Ordering::SeqCst);

        // Official layout: <InstallRoot>\launcher_tmp\<GameUUID>\decompress
        let game_uuid = resolve_game_uuid(channel, Some(install_path));
        ensure_official_layout(install_path, &game_uuid)?;
        let staging_path = official_decompress_dir(install_path, &game_uuid);
        fs::create_dir_all(&staging_path).map_err(|e| format!("Create patch staging: {}", e))?;

        // 可复用的分卷来源：所有预下载暂存目录（官方"预下载产物在正式更新时直接消费"）
        let reuse_dirs = self.preload_staging_dirs(install_path);

        let total_bytes: u64 = parts.iter().map(|part| part.size()).sum();
        // 本地已有预下载分卷时，第一条进度就报「校验本地文件」而不是「下载中」：
        // 否则按钮会在没有联网的情况下先闪一段「下载中」，用户以为走了全量下载。
        let has_local_parts = Self::has_reusable_parts(parts, &staging_path, &reuse_dirs);
        let initial_stage = if has_local_parts {
            InstallStage::VerifyingLocal
        } else {
            InstallStage::Downloading
        };
        progress_callback(DownloadProgress {
            downloaded: 0,
            total: total_bytes,
            stage: initial_stage.as_str().to_string(),
            current_file: None,
            file_index: 0,
            file_count: parts.len(),
            verified_bytes: 0,
        });
        if let Err(error) = self
            .download_parts_to_staging(
                parts,
                &staging_path,
                &reuse_dirs,
                max_concurrent,
                resume,
                &progress_callback,
            )
            .await
        {
            let cleanup_requested = CANCEL_CLEANUP_REQUESTED.load(Ordering::SeqCst);
            if !resume || cleanup_requested {
                let _ = fs::remove_dir_all(&staging_path);
            }
            return Err(error);
        }

        // 解压（解密在 zip 条目层完成）
        let part_paths = parts
            .iter()
            .enumerate()
            .map(|(index, part)| staging_path.join(Self::preload_part_file_name(&part.url, index)))
            .collect::<Vec<_>>();
        let extracted_dir = staging_path.join(".extracted");
        if extracted_dir.exists() {
            fs::remove_dir_all(&extracted_dir)
                .map_err(|e| format!("Remove previous extraction: {}", e))?;
        }
        fs::create_dir_all(&extracted_dir)
            .map_err(|e| format!("Create extraction directory: {}", e))?;

        let key_for_extract = cd_key.to_string();
        let extract_progress = progress_callback.clone();
        let extracted_dir_for_task = extracted_dir.clone();
        let extract_result = tokio::task::spawn_blocking(move || {
            Self::extract_encrypted_archive(
                &part_paths,
                &key_for_extract,
                &extracted_dir_for_task,
                expanded_bytes,
                extract_progress,
            )
        })
        .await
        .map_err(|e| format!("Archive extraction task failed: {}", e))?;

        if let Err(error) = extract_result {
            // 差量包：保留分卷（下次仍需复用），交给调用方回退
            if !error.starts_with(ERR_DELTA_ARCHIVE) {
                let _ = fs::remove_dir_all(&staging_path);
            }
            return Err(error);
        }

        // 解压产物自检：**只比长度，不做全量 MD5**。
        //
        // 原来的 `verify_archive_package_files` 会把整个解压目录（实测 8.6 GB）
        // 逐文件重读一遍算 MD5——那是整条部署链路里最大的一次纯冗余 IO，占掉了
        // 三分之一的磁盘带宽，而它能抓到的问题（解压产物内容损坏 / 坏包）在
        // 部署结束后的 `reconcile_with_manifest` 与用户主动的「校验完整性」里
        // 本来就会按最终清单再校验一次。所以这里退化成 O(条目数) 的 stat 检查：
        // 长度不符立刻失败，内容正确性交给收尾的统一校验。
        match Self::check_extracted_sizes(&extracted_dir) {
            Ok(0) => {}
            Ok(checked) => tracing::info!(
                "[archive] extracted size check passed for {} file(s)",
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

        // 应用（控制文件不落盘 + delete_files.txt + 原子替换）
        let apply_result =
            self.apply_extracted_files(&extracted_dir, Path::new(install_path), &progress_callback);
        if let Err(error) = apply_result {
            let cleanup_requested = CANCEL_CLEANUP_REQUESTED.load(Ordering::SeqCst);
            if !resume || cleanup_requested {
                let _ = fs::remove_dir_all(&staging_path);
            }
            return Err(error);
        }

        // 用最新的服务端清单落盘状态。官方补丁/预下载包内自带 `game_files`（新版加密清单，
        // 实测 md5 与远端 `files/game_files` 一致），优先用它，省一次清单下载。
        let installed_package = self.get_latest_package(channel, None).await?;
        let archive_manifest = Self::read_archive_manifest(&extracted_dir);
        let (manifest, manifest_sha256) = match archive_manifest {
            Some(pair) => {
                tracing::info!(
                    "[archive] Using manifest bundled in the archive ({} files)",
                    pair.0.len()
                );
                pair
            }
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

        // 成功：清掉补丁暂存与预下载暂存，并把"预下载完成"标记复位
        let _ = fs::remove_dir_all(&staging_path);
        self.cleanup_preload_staging(install_path);
        let _ = self.save_preload_state(channel, &installed_package.version, false);

        tracing::info!(
            "[archive] Applied patch archive: version={}, parts={}",
            installed_package.version,
            parts.len()
        );
        Ok(installed_package.version)
    }

    /// 从分卷 URL 推断本地文件名（去掉查询串）；文件名非法时回退为 part_###.zip
    /// 校验「预下载产物是否真的还在磁盘上」。
    ///
    /// 为什么需要：`game_state/{channel}.json` 里的 `preload_completed` 只是**写入当时的快照**，
    /// 之后用户可能手动删了 `launcher_tmp`、被官方启动器清理、或换了安装目录。
    /// 若直接相信这个标志，界面就会显示「已预下载」但本地一个分卷都没有（真实发生过的 bug）。
    ///
    /// 判据（与官方 `ccgdz OnGetAllFiles` + `cul CheckFile` 一致）：
    /// 在任一预下载目录里至少存在一个**非空**分卷文件；若该目录带版本标记，标记须与目标版本一致。
    pub(super) fn preload_payload_present(&self, install_path: &str, target_version: &str) -> bool {
        for dir in self.preload_staging_dirs(install_path) {
            // 有版本标记时以标记为准；官方自己下的产物没有标记，此时退化为「只要有分卷就算存在」。
            let marker_version = Self::preload_staging_version(&dir.to_string_lossy());
            if let Some(version) = marker_version.as_deref() {
                if version != target_version {
                    continue;
                }
            }
            let has_part = fs::read_dir(&dir)
                .map(|entries| {
                    entries.flatten().any(|entry| {
                        let path = entry.path();
                        let name = entry.file_name().to_string_lossy().to_string();
                        if !path.is_file() {
                            return false;
                        }
                        // 忽略标记文件与官方元数据
                        if name.starts_with('.') || name.eq_ignore_ascii_case(UPDATE_STATE_FILE) {
                            return false;
                        }
                        // 0 字节视为未完成
                        path.metadata().map(|m| m.len() > 0).unwrap_or(false)
                    })
                })
                .unwrap_or(false);
            if has_part {
                return true;
            }
        }
        false
    }

    /// 本地是否已有**任何**可复用的分卷（只看文件存在与字节数，不做 MD5）。
    ///
    /// 仅用于决定**第一条进度事件**该报「下载中」还是「校验本地文件」：
    /// 这是给用户看的阶段标签，宁可乐观（有文件就报校验），真正的可用性判定
    /// 仍然由 `download_parts_to_staging` 逐卷 MD5 决定。所以这里不做哈希，
    /// 避免在发第一条进度之前先卡上几十秒。
    pub(super) fn has_reusable_parts(parts: &[PatchPart], staging_path: &Path, reuse_dirs: &[PathBuf]) -> bool {
        for (index, part) in parts.iter().enumerate() {
            let file_name = Self::preload_part_file_name(&part.url, index);
            let candidates = [
                staging_path.join(&file_name),
                Self::preload_part_tmp_path(staging_path, &file_name),
            ];
            let mut found = candidates
                .iter()
                .any(|path| path.metadata().map(|m| m.len() > 0).unwrap_or(false));
            if !found {
                // 官方/旧版预下载目录里可能存着成品名或 `.tmp` 名
                found = reuse_dirs.iter().any(|dir| {
                    [file_name.clone(), format!("{}{}", file_name, PART_DOWNLOADING_SUFFIX)]
                        .iter()
                        .any(|candidate| {
                            dir.join(candidate)
                                .metadata()
                                .map(|m| m.len() > 0)
                                .unwrap_or(false)
                        })
                });
            }
            if found {
                return true;
            }
        }
        false
    }

    pub(super) fn preload_part_file_name(url: &str, index: usize) -> String {
        let path = url.split('?').next().unwrap_or("");
        let name = path.rsplit('/').next().unwrap_or("");
        if Self::validate_path(name).is_ok() {
            name.to_string()
        } else {
            format!("part_{:03}.zip", index + 1)
        }
    }

    /// Official-style in-progress part file name: `<name>.zip.00N.tmp`.
    ///
    /// The official launcher downloads parts with a `.tmp` suffix and only strips it
    /// after MD5 verification; mirroring that avoids reusing half-written parts.
    pub(super) fn preload_part_tmp_path(dir: &Path, file_name: &str) -> PathBuf {
        dir.join(format!("{}{}", file_name, PART_DOWNLOADING_SUFFIX))
    }

    /// Create/reuse the **official-layout** preload dir:
    /// `<InstallRoot>\launcher_tmp\<GameUUID>\preload`.
    ///
    /// Same target version => reuse (keep parts for resume). Version changed => wipe + recreate.
    pub(super) fn prepare_official_preload_dir(
        channel: &GameChannel,
        install_path: &str,
        version: &str,
    ) -> Result<PathBuf, String> {
        let game_uuid = resolve_game_uuid(channel, Some(install_path));
        ensure_official_layout(install_path, &game_uuid)?;
        let dir = official_preload_dir(install_path, &game_uuid);
        let marker = dir.join(PRELOAD_VERSION_MARKER);
        let same_version = fs::read_to_string(&marker)
            .map(|content| content.trim() == version)
            .unwrap_or(false);
        if !same_version && dir.exists() {
            tracing::info!(
                "[preload] Version changed, clearing official preload dir: {}",
                dir.display()
            );
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).map_err(|e| format!("Create preload dir: {}", e))?;
        }
        // Forward compatibility: adopt parts left by older versions of this app.
        // Done AFTER the version check so we never migrate into a directory we just wiped
        // for a different target version.
        migrate_legacy_preload(install_path, &game_uuid);
        fs::create_dir_all(&dir).map_err(|e| format!("Create preload dir: {}", e))?;
        fs::write(&marker, version).map_err(|e| format!("Write preload marker: {}", e))?;
        Ok(dir)
    }

    /// 本地是否已经存在**目标版本**的补丁分卷（官方发版后 `pre_patch` 会消失）。
    ///
    /// 官方只在正式发版**之前**下发 `pre_patch`；发版之后接口只剩 `patch`，
    /// 但用户此前预下载的分卷还安静躺在 `launcher_tmp\<UUID>\preload` 里。
    /// 这是实打实的「已预下载、等发版」状态，界面应当如实显示，而不是因为
    /// 接口字段消失了就当作没预下载过。
    ///
    /// 判定用分卷**文件名前缀**：官方分卷名形如
    /// `<随机id>_<目标版本>_<起始版本>.zip.001`，例如
    /// `tLdYeYsB1ZAqEgiD_1_7_2_1_6_4.zip.001`。只要目录里存在带
    /// `_<target_version>_` 的非空分卷，就认为该版本已预下载。
    ///
    /// 这里**不校验 MD5**：这是状态查询，会在 `check_status` 里频繁调用；
    /// 真正的完整性由复用阶段 `download_parts_to_staging` 的 MD5 比对负责，
    /// 对不上会自动重新下载。状态显示只负责「有没有」。
    pub(super) fn preload_volumes_present(&self, install_path: &str, target_version: &str) -> bool {
        if target_version.trim().is_empty() {
            return false;
        }
        // 1.6.4 -> 1_6_4
        let tagged = format!("_{}_", target_version.trim().replace('.', "_"));
        for dir in self.preload_staging_dirs(install_path) {
            let Ok(entries) = fs::read_dir(&dir) else {
                continue;
            };
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                if !name.contains(&tagged) {
                    continue;
                }
                let path = entry.path();
                if !path.is_file() {
                    continue;
                }
                // 0 字节视为未完成
                if path.metadata().map(|m| m.len() > 0).unwrap_or(false) {
                    return true;
                }
            }
        }
        false
    }

    /// 读取预下载目录内记录的目标版本（`.preload_version` 标记）。
    ///
    /// 官方自己下载的产物**没有**这个标记，此时返回 `None`，调用方应退化为
    /// 「只要目录里有非空分卷就算存在」。
    pub(super) fn preload_staging_version(dir: &str) -> Option<String> {
        let content = fs::read_to_string(Path::new(dir).join(PRELOAD_VERSION_MARKER)).ok()?;
        Some(content.trim().to_string())
    }

    /// List all reusable preload payload dirs (newest first).
    ///
    /// Covers BOTH layouts so the two implementations recognise each other:
    /// 1. Official `<InstallRoot>\launcher_tmp\<32hex>\preload`
    /// 2. Legacy `<InstallRoot>.staging.preload.<uuid>` (older versions of this app)
    pub(super) fn preload_staging_dirs(&self, install_path: &str) -> Vec<PathBuf> {
        let mut dirs: Vec<(std::time::SystemTime, PathBuf)> = Vec::new();

        // 1) Official layout: <InstallRoot>\launcher_tmp\<32hex>\preload
        //    (created by the official launcher, or by us). Official stores `.zip.00N.tmp`
        //    there, so no suffix filtering here -- callers match by name + MD5.
        let tmp_root = launcher_tmp_root(install_path);
        if let Ok(entries) = fs::read_dir(&tmp_root) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                if !is_hex32(&name) || !entry.path().is_dir() {
                    continue;
                }
                let preload = entry.path().join(OFFICIAL_PRELOAD_SUBDIR);
                if !preload.is_dir() {
                    continue;
                }
                let modified = preload
                    .metadata()
                    .and_then(|meta| meta.modified())
                    .unwrap_or(std::time::SystemTime::UNIX_EPOCH);
                dirs.push((modified, preload));
            }
        }

        // 2) Legacy layout: <install>.staging.preload.* (previous versions of this app)
        if let (Some(parent), Some(stem)) = (
            Path::new(install_path).parent(),
            Path::new(install_path).file_name().and_then(|s| s.to_str()),
        ) {
            let prefix = format!("{}.staging.preload.", stem);
            if let Ok(entries) = fs::read_dir(parent) {
                for entry in entries.flatten() {
                    let name = entry.file_name().to_string_lossy().to_string();
                    if !name.starts_with(&prefix) || !entry.path().is_dir() {
                        continue;
                    }
                    let modified = entry
                        .metadata()
                        .and_then(|meta| meta.modified())
                        .unwrap_or(std::time::SystemTime::UNIX_EPOCH);
                    dirs.push((modified, entry.path()));
                }
            }
        }

        // Newest first: prefer the most recent preload payload
        dirs.sort_by(|a, b| b.0.cmp(&a.0));
        dirs.into_iter().map(|(_, path)| path).collect()
    }

    /// 清理全部预下载 staging 目录
    pub(super) fn cleanup_preload_staging(&self, install_path: &str) {
        for dir in self.preload_staging_dirs(install_path) {
            let _ = fs::remove_dir_all(dir);
        }
    }

    /// 保存 payload 状态到文件
    pub(super) fn save_payload_state(
        &self,
        channel: &GameChannel,
        version: &str,
        manifest_sha256: &str,
        manifest: &[ManifestFile],
    ) -> Result<(), String> {
        let state_dir = crate::utils::paths::app_data_dir()
            .map_err(|e| format!("App data dir: {}", e))?
            .join("game_state");

        fs::create_dir_all(&state_dir).map_err(|e| format!("Create state dir: {}", e))?;

        // Preserve existing preload state if present
        let existing = self.load_payload_state(channel);

        let state = PayloadState {
            channel: channel.as_str().to_string(),
            version: version.to_string(),
            manifest_sha256: manifest_sha256.to_string(),
            file_count: manifest.len(),
            total_bytes: manifest.iter().map(|f| f.size.max(0) as u64).sum(),
            updated_at: chrono::Utc::now().to_rfc3339(),
            preload_version: existing.as_ref().and_then(|s| s.preload_version.clone()),
            preload_completed: existing.as_ref().map_or(false, |s| s.preload_completed),
        };

        let state_file = state_dir.join(format!("{}.json", channel.as_str()));
        let json =
            serde_json::to_string_pretty(&state).map_err(|e| format!("JSON serialize: {}", e))?;

        // 原子写入：先写临时文件，再重命名
        let tmp_file = state_file.with_extension("json.tmp");
        fs::write(&tmp_file, &json).map_err(|e| format!("Write state: {}", e))?;
        fs::rename(&tmp_file, &state_file).map_err(|e| format!("Rename state: {}", e))?;

        Ok(())
    }

    /// 读取 payload 状态（同步版本，供内部使用）
    pub(super) fn load_payload_state(&self, channel: &GameChannel) -> Option<PayloadState> {
        let state_dir = crate::utils::paths::app_data_dir().ok()?.join("game_state");
        let state_file = state_dir.join(format!("{}.json", channel.as_str()));
        let content = fs::read_to_string(&state_file).ok()?;
        serde_json::from_str(&content).ok()
    }

    /// 读取 payload 状态（异步版本，供外部使用）
    pub async fn get_payload_state(&self, channel: &GameChannel) -> Option<PayloadState> {
        self.load_payload_state(channel)
    }

    /// 保存预下载状态
    pub(super) fn save_preload_state(
        &self,
        channel: &GameChannel,
        preload_version: &str,
        completed: bool,
    ) -> Result<(), String> {
        let state_dir = crate::utils::paths::app_data_dir()
            .map_err(|e| format!("App data dir: {}", e))?
            .join("game_state");

        fs::create_dir_all(&state_dir).map_err(|e| format!("Create state dir: {}", e))?;

        let mut existing = self
            .load_payload_state(channel)
            .unwrap_or_else(|| PayloadState {
                channel: channel.as_str().to_string(),
                version: String::new(),
                manifest_sha256: String::new(),
                file_count: 0,
                total_bytes: 0,
                updated_at: String::new(),
                preload_version: None,
                preload_completed: false,
            });

        existing.preload_version = Some(preload_version.to_string());
        existing.preload_completed = completed;

        let state_file = state_dir.join(format!("{}.json", channel.as_str()));
        let json = serde_json::to_string_pretty(&existing)
            .map_err(|e| format!("JSON serialize: {}", e))?;

        let tmp_file = state_file.with_extension("json.tmp");
        fs::write(&tmp_file, &json).map_err(|e| format!("Write state: {}", e))?;
        fs::rename(&tmp_file, &state_file).map_err(|e| format!("Rename state: {}", e))?;

        Ok(())
    }

    // ========== Banner / Announcement / Background ==========
}
