use super::*;
use super::download::download_single_file;

impl GameLauncherService {
    /// 切换游戏渠道（5阶段流程）
    pub async fn switch_channel(
        &self,
        from_channel: &GameChannel,
        to_channel: &GameChannel,
        install_path: &str,
        app: tauri::AppHandle,
    ) -> Result<String, String> {
        if self.has_active_operation().await {
            return Err("Another operation is in progress".to_string());
        }

        tracing::info!(
            "[switch] Starting: {} -> {}, path={}",
            from_channel.as_str(),
            to_channel.as_str(),
            install_path
        );

        let game_dir = Path::new(install_path);
        let staging_dir = game_dir.join(".switch.download");
        let backup_root = game_dir.join(".switch");

        let emit = |phase: &str,
                    downloaded: u64,
                    total: u64,
                    file: Option<String>,
                    idx: usize,
                    count: usize| {
            let progress = SwitchProgress {
                phase: phase.to_string(),
                downloaded,
                total,
                current_file: file,
                file_index: idx,
                file_count: count,
                from_channel: from_channel.as_str().to_string(),
                to_channel: to_channel.as_str().to_string(),
            };
            let _ = app.emit("launcher://switch-progress", &progress);
            let _ = app.emit("launcher://progress", &ActiveOperation::Switching(progress));
        };

        // 失败/取消的**终态事件**：前端靠 `phase === "error"` 才会把按钮从「切换中」
        // 复位（`localActiveOp` 只在收到终态或组件重挂时清空），只返回 `Err` 会让
        // 界面永远卡在切换中。所有失败路径必须先走这里再 `return Err`。
        // 进程预检（Phase 0）发生在 `set_active_operation` 之前，前端还没进切换态，
        // 不需要发终态。
        let emit_terminal = |phase: &str| {
            emit(phase, 0, 0, None, 0, 0);
        };

        // ===== Phase 0: 游戏进程预检 =====
        // 两个渠道的游戏进程同名（`Arknights.exe` / `Endfield.exe`），渠道参数取哪个
        // 都一样。文件被游戏或其伴生组件（AntiCheatExpert、启动器 WebView 等）占用时
        // Phase 4 的覆盖写入会拿到 os error 32，所以进任何阶段前先拦住。
        let running = crate::utils::process::exists_once(from_channel.process_name());
        if running {
            tracing::warn!(
                "[switch] Refused: game process {} is running",
                from_channel.process_name()
            );
            return Err(format!(
                "Game is running ({}). Stop it before switching channels.",
                from_channel.process_name()
            ));
        }

        // ===== Phase 1: Fetch manifests + diff =====
        self.set_active_operation(Some(ActiveOperation::Switching(SwitchProgress {
            phase: "checking".to_string(),
            downloaded: 0,
            total: 0,
            current_file: None,
            file_index: 0,
            file_count: 0,
            from_channel: from_channel.as_str().to_string(),
            to_channel: to_channel.as_str().to_string(),
        })))
        .await;

        if SWITCH_CANCELLED.load(Ordering::SeqCst) {
            self.set_active_operation(None).await;
            emit_terminal("error");
            reset_switch_cancel();
            return Err("Switch cancelled".to_string());
        }

        let from_remote = match self.get_latest_package(from_channel, None).await {
            Ok(v) => v,
            Err(e) => {
                self.set_active_operation(None).await;
                emit_terminal("error");
                return Err(e);
            }
        };
        if SWITCH_CANCELLED.load(Ordering::SeqCst) {
            self.set_active_operation(None).await;
            emit_terminal("error");
            reset_switch_cancel();
            return Err("Switch cancelled".to_string());
        }
        let to_remote = match self.get_latest_package(to_channel, None).await {
            Ok(v) => v,
            Err(e) => {
                self.set_active_operation(None).await;
                emit_terminal("error");
                return Err(e);
            }
        };
        if SWITCH_CANCELLED.load(Ordering::SeqCst) {
            self.set_active_operation(None).await;
            emit_terminal("error");
            reset_switch_cancel();
            return Err("Switch cancelled".to_string());
        }
        let (from_manifest, _) = match self.fetch_manifest(&from_remote.resource_base_url).await {
            Ok(v) => v,
            Err(e) => {
                self.set_active_operation(None).await;
                emit_terminal("error");
                return Err(e);
            }
        };
        if SWITCH_CANCELLED.load(Ordering::SeqCst) {
            self.set_active_operation(None).await;
            emit_terminal("error");
            reset_switch_cancel();
            return Err("Switch cancelled".to_string());
        }
        let (to_manifest, _) = match self.fetch_manifest(&to_remote.resource_base_url).await {
            Ok(v) => v,
            Err(e) => {
                self.set_active_operation(None).await;
                emit_terminal("error");
                return Err(e);
            }
        };

        let from_map: std::collections::HashMap<&str, &ManifestFile> =
            from_manifest.iter().map(|f| (f.path.as_str(), f)).collect();
        let to_map: std::collections::HashMap<&str, &ManifestFile> =
            to_manifest.iter().map(|f| (f.path.as_str(), f)).collect();

        let mut files_to_download: Vec<ManifestFile> = Vec::new();
        let mut files_to_remove: Vec<ManifestFile> = Vec::new();

        for (path, to_entry) in &to_map {
            match from_map.get(path) {
                Some(from_entry) => {
                    if from_entry.md5 != to_entry.md5 || from_entry.size != to_entry.size {
                        files_to_download.push((*to_entry).clone());
                    }
                }
                None => {
                    files_to_download.push((*to_entry).clone());
                }
            }
        }
        for (path, from_entry) in &from_map {
            if !to_map.contains_key(path) {
                files_to_remove.push((*from_entry).clone());
            }
        }

        tracing::info!(
            "[switch] Diff: {} to download, {} to remove",
            files_to_download.len(),
            files_to_remove.len()
        );

        if files_to_download.is_empty() && files_to_remove.is_empty() {
            self.set_active_operation(None).await;
            return Ok(to_remote.version);
        }

        // ===== Phase 2: Download to staging =====
        fs::create_dir_all(&staging_dir).map_err(|e| format!("Create staging dir: {}", e))?;
        let mut downloaded_files: Vec<PathBuf> = Vec::new();

        let total_download_bytes: u64 =
            files_to_download.iter().map(|f| f.size.max(0) as u64).sum();
        let mut accumulated_bytes: u64 = 0;

        for (idx, file) in files_to_download.iter().enumerate() {
            if SWITCH_CANCELLED.load(Ordering::SeqCst) {
                tracing::info!("[switch] Cancelled during download, cleaning staging");
                for f in &downloaded_files {
                    let _ = fs::remove_file(f);
                }
                let _ = fs::remove_dir_all(&staging_dir);
                self.set_active_operation(None).await;
                emit_terminal("error");
                reset_switch_cancel();
                return Err("Switch cancelled".to_string());
            }

            let dest = staging_dir.join(&file.path);
            if let Some(parent) = dest.parent() {
                fs::create_dir_all(parent).ok();
            }

            let backup_path = backup_root.join(to_channel.as_str()).join(&file.path);
            let file_size = file.size.max(0) as u64;

            if backup_path.exists() {
                if let Ok(meta) = fs::metadata(&backup_path) {
                    if meta.len() as i64 == file.size {
                        if hg_crypto::verify_md5(backup_path.to_str().unwrap_or(""), &file.md5)
                            .unwrap_or(false)
                        {
                            tracing::info!("[switch] Reusing backup for {}", file.path);
                            fs::copy(&backup_path, &dest)
                                .map_err(|e| format!("Copy backup: {}", e))?;
                            accumulated_bytes += file_size;
                            downloaded_files.push(dest);
                            emit(
                                "downloading",
                                accumulated_bytes,
                                total_download_bytes,
                                Some(file.path.clone()),
                                idx,
                                files_to_download.len(),
                            );
                            continue;
                        }
                    }
                }
            }

            let download_url = format!("{}/{}", to_remote.resource_base_url, file.path);
            emit(
                "downloading",
                accumulated_bytes,
                total_download_bytes,
                Some(file.path.clone()),
                idx,
                files_to_download.len(),
            );

            let dl_counter = Arc::new(AtomicU64::new(0));
            let dl_counter_clone = dl_counter.clone();
            let dest_clone = dest.to_string_lossy().to_string();
            let md5_clone = file.md5.clone();
            let url_clone = download_url.clone();

            let result = download_single_file(
                &self.download_client,
                &url_clone,
                &dest_clone,
                &md5_clone,
                dl_counter_clone,
                file_size,
                false,
            )
            .await;
            match result {
                Ok(()) => {
                    accumulated_bytes += file_size;
                    downloaded_files.push(dest);
                }
                Err(e) => {
                    tracing::error!("[switch] Download failed for {}: {}", file.path, e);
                    for f in &downloaded_files {
                        let _ = fs::remove_file(f);
                    }
                    let _ = fs::remove_dir_all(&staging_dir);
                    self.set_active_operation(None).await;
                    emit_terminal("error");
                    return Err(format!("Download failed for {}: {}", file.path, e));
                }
            }
        }

        tracing::info!(
            "[switch] Phase 2 complete: {} files in staging",
            downloaded_files.len()
        );

        // ===== Phase 2.5: 写盘前再查一次占用 =====
        // 下载可能持续很久，期间用户可能把游戏打开；此时还没删任何文件，
        // 直接干净退出比 Phase 3 删到一半再失败好。命中时返回 LOCKED_BY。
        let occupancy = {
            let install_path = install_path.to_string();
            let channel = to_channel.clone();
            tokio::task::spawn_blocking(move || {
                check_install_dir_occupancy(&install_path, &channel)
            })
            .await
            .unwrap_or_else(|error| {
                tracing::warn!("[switch] Occupancy re-check failed: {error}");
                crate::utils::dir_lock::DirOccupancy {
                    locked: false,
                    processes: Vec::new(),
                }
            })
        };
        if occupancy.locked {
            let message = crate::utils::dir_lock::locked_by_message(&occupancy.processes);
            tracing::warn!("[switch] Refused before apply: {message}");
            let _ = fs::remove_dir_all(&staging_dir);
            self.set_active_operation(None).await;
            emit_terminal("error");
            return Err(message);
        }

        // ===== Phase 3: Backup old files + delete =====
        let backup_dir = backup_root.join(from_channel.as_str());
        let mut backed_up_files: Vec<(PathBuf, PathBuf)> = Vec::new();

        // 备份范围 = 将被删除的文件 + 将被覆盖且本地存在的 MD5 差异文件。
        // 后者让反向切换能命中 Phase 2 的「Reusing backup」快速路径：
        // 官↔B 来回切时，520 MB 的共有差异文件不再需要重新下载。
        let mut backup_source: Vec<(&ManifestFile, bool)> =
            files_to_remove.iter().map(|f| (f, false)).collect();
        backup_source.extend(
            files_to_download
                .iter()
                .filter(|f| game_dir.join(&f.path).exists())
                .map(|f| (f, true)),
        );

        for (idx, (file, will_overwrite)) in backup_source.iter().enumerate() {
            if SWITCH_CANCELLED.load(Ordering::SeqCst) {
                tracing::info!("[switch] Cancelled during backup, restoring");
                rollback_switch_backups(&backed_up_files);
                // 覆盖型备份的原文件仍在原地（Phase 4 才覆盖），无需恢复；
                // 删除型备份由上面的回滚放回。
                let _ = fs::remove_dir_all(&staging_dir);
                self.set_active_operation(None).await;
                emit_terminal("error");
                reset_switch_cancel();
                return Err("Switch cancelled".to_string());
            }

            let original = game_dir.join(&file.path);
            let backup = backup_dir.join(&file.path);
            if let Some(parent) = backup.parent() {
                fs::create_dir_all(parent).ok();
            }

            emit(
                "backing_up",
                idx as u64,
                backup_source.len() as u64,
                Some(file.path.clone()),
                idx,
                backup_source.len(),
            );

            if original.exists() {
                if let Err(e) = fs::copy(&original, &backup) {
                    // 失败时原文件还没动，但之前删除型备份可能已移走旧文件：整体还原。
                    rollback_switch_backups(&backed_up_files);
                    let _ = fs::remove_dir_all(&staging_dir);
                    self.set_active_operation(None).await;
                    emit_terminal("error");
                    return Err(switch_write_error("Backup copy", &original, &e));
                }
                // 覆盖型备份只留副本，不删原文件（原文件会在 Phase 4 被覆盖）；
                // 删除型备份照旧移走原文件
                if !will_overwrite {
                    if let Err(e) = fs::remove_file(&original) {
                        rollback_switch_backups(&backed_up_files);
                        let _ = fs::remove_dir_all(&staging_dir);
                        self.set_active_operation(None).await;
                        emit_terminal("error");
                        return Err(switch_write_error("Delete original", &original, &e));
                    }
                }
                backed_up_files.push((original, backup));
            }
        }

        tracing::info!(
            "[switch] Phase 3 complete: {} files backed up",
            backed_up_files.len()
        );

        // ===== Phase 4: Copy staging to game dir =====
        let mut moved_files: Vec<PathBuf> = Vec::new();

        for (idx, file) in files_to_download.iter().enumerate() {
            if SWITCH_CANCELLED.load(Ordering::SeqCst) {
                tracing::info!("[switch] Cancelled during move, rolling back");
                for dst in &moved_files {
                    let _ = fs::remove_file(dst);
                    let relative = dst.strip_prefix(game_dir).unwrap_or(dst);
                    let backup = backup_dir.join(relative);
                    if backup.exists() {
                        if let Some(parent) = dst.parent() {
                            fs::create_dir_all(parent).ok();
                        }
                        fs::copy(backup, dst).ok();
                    }
                }
                // 删除型旧文件（Phase 3 已移走）不在 moved_files 里，单独放回。
                rollback_switch_backups(&backed_up_files);
                let _ = fs::remove_dir_all(&staging_dir);
                self.set_active_operation(None).await;
                emit_terminal("error");
                reset_switch_cancel();
                return Err("Switch cancelled".to_string());
            }

            let src = staging_dir.join(&file.path);
            let dst = game_dir.join(&file.path);
            if let Some(parent) = dst.parent() {
                fs::create_dir_all(parent).ok();
            }

            emit(
                "moving",
                idx as u64,
                files_to_download.len() as u64,
                Some(file.path.clone()),
                idx,
                files_to_download.len(),
            );

            // 原子替换：先写 `<目标>.hgtmp`，成功后再 rename 覆盖。失败时目标文件
            // 保持原样（不会像 fs::copy 那样留下写了一半的文件）。
            let temp_path = PathBuf::from(format!("{}.hgtmp", dst.display()));
            let _ = fs::remove_file(&temp_path);
            let apply_result = (|| -> std::io::Result<()> {
                fs::copy(&src, &temp_path)?;
                fs::rename(&temp_path, &dst)?;
                Ok(())
            })();
            if let Err(e) = apply_result {
                let _ = fs::remove_file(&temp_path);
                // 目标文件被占用（os error 32，游戏/杀软/伴生进程）或其它 IO 失败：
                // 目录此刻停在半切换状态，必须整体回滚——已覆盖的文件从备份还原，
                // 已删除的文件从备份放回，让目录回到 from_channel 的完整状态。
                tracing::error!(
                    "[switch] Apply failed for {} ({}), rolling back",
                    file.path,
                    e
                );
                // 当前文件可能已有旧版本：先单独从备份还原（它不在 moved_files 里）。
                let relative = dst.strip_prefix(game_dir).unwrap_or(&dst);
                let backup = backup_dir.join(relative);
                if backup.exists() {
                    if let Some(parent) = dst.parent() {
                        fs::create_dir_all(parent).ok();
                    }
                    fs::copy(&backup, &dst).ok();
                }
                for dst_moved in &moved_files {
                    let _ = fs::remove_file(dst_moved);
                    let relative = dst_moved.strip_prefix(game_dir).unwrap_or(dst_moved);
                    let backup = backup_dir.join(relative);
                    if backup.exists() {
                        if let Some(parent) = dst_moved.parent() {
                            fs::create_dir_all(parent).ok();
                        }
                        fs::copy(&backup, dst_moved).ok();
                    }
                }
                rollback_switch_backups(&backed_up_files);
                let _ = fs::remove_dir_all(&staging_dir);
                self.set_active_operation(None).await;
                emit_terminal("error");
                // 回滚说明放在前面、`LOCKED_BY:` 放最末尾，前端只把后者当进程列表。
                let mut message = format!(
                    "Move to game dir {}: {} — switched files were rolled back. Close the game and programs that may lock its files, then retry.",
                    dst.display(),
                    e
                );
                if let Some(suffix) = locker_suffix(&dst, &e) {
                    message.push(' ');
                    message.push_str(&suffix);
                }
                return Err(message);
            }
            moved_files.push(dst);
        }

        tracing::info!(
            "[switch] Phase 4 complete: {} files moved to game dir",
            moved_files.len()
        );

        // ===== Phase 5: Cleanup =====
        let _ = fs::remove_dir_all(&staging_dir);

        emit("completed", 0, 0, None, 0, 0);
        tokio::time::sleep(Duration::from_secs(1)).await;
        self.set_active_operation(None).await;

        tracing::info!(
            "[switch] Channel switch complete: {} -> {}",
            from_channel.as_str(),
            to_channel.as_str()
        );
        Ok(to_remote.version)
    }
}
