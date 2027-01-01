use super::*;

impl GameLauncherService {
    /// 解压 WinZip AES 加密的分卷 zip（顺序拼接后解密），产物落到 `output_dir`。
    ///
    /// 差量形态检测：官方补丁包有两种内容形态——"最终文件包"（解压即用）与"差量包"
    /// （条目形如 `vfs_files/vfs_patch/diff_<a>_<b>/xxx_patch`，必须由 hpatch 结合本地 base
    /// 文件打补丁，见 Patch.exe / `CPatchCotroller::DoPatch`）。本实现不包含 hpatch，
    /// 因此一旦发现差量条目就返回 `ERR_DELTA_ARCHIVE` 前缀的错误，交由调用方回退到
    /// "清单逐文件下载"路径，绝不把 `_patch` 当游戏文件铺进安装目录。
    pub(super) fn extract_encrypted_archive(
        part_paths: &[PathBuf],
        cd_key: &str,
        output_dir: &Path,
        expected_bytes: u64,
        progress_callback: Arc<dyn Fn(DownloadProgress) + Send + Sync>,
    ) -> Result<(), String> {
        let reader = MultipartZipReader::new(part_paths)
            .map_err(|e| format!("Open archive parts: {}", e))?;
        let mut archive =
            zip::ZipArchive::new(reader).map_err(|e| format!("Open archive: {}", e))?;
        let file_count = archive.len();

        // 第一遍：统计解压总量 + 差量形态检测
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
                    delta_entries.push(name.clone());
                }
                continue;
            }
            let file = archive
                .by_index_decrypt(index, cd_key.as_bytes())
                .map_err(|e| format!("Decrypt archive entry: {}", e))?;
            if !file.is_dir() {
                total_bytes = total_bytes
                    .checked_add(file.size())
                    .ok_or_else(|| "Archive is too large".to_string())?;
            }
        }
        if !delta_entries.is_empty() {
            return Err(format!(
                "{} archive contains hpatch delta entries (e.g. {}), which require Patch.exe",
                ERR_DELTA_ARCHIVE,
                delta_entries.join(", ")
            ));
        }
        // `total_size` 只是服务端的"预留空间估计"（实测 1.66×~2.5×），仅在没有实际条目时兜底，
        // 避免进度条分母虚高（见逆向文档 §6.3）。
        if total_bytes == 0 {
            total_bytes = expected_bytes;
        }

        let mut extracted_bytes = 0u64;
        let mut extracted_files = 0usize;
        let mut seen_paths = HashSet::new();
        let mut buffer = vec![0u8; 1024 * 1024];

        for index in 0..file_count {
            if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                return Err("Archive installation cancelled".to_string());
            }
            let entry_name = archive
                .name_for_index(index)
                .ok_or_else(|| "Invalid path in archive".to_string())?
                .map_err(|e| format!("Resolve zip entry name: {}", e))?
                .to_string();
            let safe_name = entry_name.trim_end_matches(['/', '\\']);
            GameLauncherService::validate_path(safe_name)?;

            let mut entry = archive
                .by_index_decrypt(index, cd_key.as_bytes())
                .map_err(|e| format!("Decrypt archive entry: {}", e))?;
            let relative = entry
                .enclosed_name()
                .ok_or_else(|| format!("Unsafe path in archive: {}", entry_name))?
                .to_path_buf();
            let normalized = relative.to_string_lossy().replace('\\', "/").to_lowercase();
            if !seen_paths.insert(normalized) {
                return Err(format!("Duplicate path in archive: {}", entry_name));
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
                    return Err("Archive installation cancelled".to_string());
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
            return Err("Archive contains no installable files".to_string());
        }
        Ok(())
    }

    /// 把解压产物应用到游戏安装目录。
    ///
    /// 与官方（Games.exe `CCopyGameFile`，RVA `0x00277c50` / `0x00278dc0`）对齐的三条规则：
    /// 1. **包内控制文件不落盘**：`package_files` / `delete_files.txt` / `patch.json` 只用于驱动流程，
    ///    实测官方安装目录里不存在它们（`game_files` 是正式文件，照常应用）；
    /// 2. **按 `delete_files.txt` 删除旧文件**：官方会拼出 `<目录>\delete_files.txt` 并逐条删除；
    /// 3. **原子替换**：先写 `<目标>.hgtmp`，校验长度后再 rename 覆盖，避免半写文件。
    pub(super) fn apply_extracted_files(
        &self,
        extracted_dir: &Path,
        install_dir: &Path,
        progress_callback: &Arc<dyn Fn(DownloadProgress) + Send + Sync>,
    ) -> Result<(), String> {
        let entries = WalkDir::new(extracted_dir)
            .into_iter()
            .map(|entry| entry.map_err(|e| format!("Read extracted files: {}", e)))
            .collect::<Result<Vec<_>, _>>()?
            .into_iter()
            .filter(|entry| entry.file_type().is_file())
            .collect::<Vec<_>>();

        let mut files: Vec<(PathBuf, PathBuf, u64)> = Vec::new();
        for entry in &entries {
            let relative = entry
                .path()
                .strip_prefix(extracted_dir)
                .map_err(|e| format!("Resolve extracted file path: {}", e))?
                .to_path_buf();
            if is_archive_control_file(&relative) {
                continue;
            }
            // Never apply archive content into our own work area (see remove_deleted_files).
            if relative
                .components()
                .next()
                .and_then(|c| c.as_os_str().to_str())
                .map(|first| first.eq_ignore_ascii_case(LAUNCHER_TMP_DIR))
                .unwrap_or(false)
            {
                tracing::warn!(
                    "[apply] Refusing to overwrite work area: {}",
                    relative.display()
                );
                continue;
            }
            let size = entry
                .metadata()
                .map_err(|e| format!("Read extracted file metadata: {}", e))?
                .len();
            files.push((relative, entry.path().to_path_buf(), size));
        }

        let total_bytes: u64 = files.iter().map(|(_, _, size)| *size).sum();
        let total_files = files.len();
        tracing::info!(
            "[apply] applying {} file(s), {:.1} MiB",
            total_files,
            total_bytes as f64 / 1048576.0
        );

        // 并行应用：解压产物落在 `<InstallRoot>\launcher_tmp\<UUID>\decompress\.extracted`，
        // 与最终位置**同一个卷**，所以每个文件都是同卷 `rename`（零数据搬运）而不是
        // 读写复制。顺序执行时这一步既是单线程、又要为整包数据做一次完整复制，
        // 是整条部署链路里最没必要的一段。
        //
        // 并发安全：目标路径在包内唯一（解压器已用 `seen_paths` 拒绝重复路径），
        // 每个 worker 只碰自己的 (源, 目标) 对，互不重叠。
        let apply_workers = crate::services::game_launcher_service::MAX_DEPLOY_WORKERS
            .min(total_files.max(1));
        let next = AtomicUsize::new(0);
        let copied = AtomicU64::new(0);
        // 已完成条目数：进度与「文件/秒」都基于它，必须单调递增
        let done_files = AtomicUsize::new(0);
        let first_error: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);
        let has_error = AtomicBool::new(false);

        std::thread::scope(|scope| {
            for _ in 0..apply_workers {
                scope.spawn(|| loop {
                    if DOWNLOAD_CANCELLED.load(Ordering::Relaxed)
                        || has_error.load(Ordering::Relaxed)
                    {
                        return;
                    }
                    let index = next.fetch_add(1, Ordering::Relaxed);
                    let Some((relative, source_path, size)) = files.get(index) else {
                        return;
                    };

                    let result = (|| -> Result<u64, String> {
                        let destination = install_dir.join(relative);
                        if let Some(parent) = destination.parent() {
                            fs::create_dir_all(parent).map_err(|e| {
                                format!("Create install directory {}: {}", parent.display(), e)
                            })?;
                        }
                        // 原子替换：先写 `<目标>.hgtmp`，长度核对后 rename 覆盖。
                        // 同卷时 `rename` 不搬数据，`hgtmp` 只是保证原子性。
                        let temp_path =
                            PathBuf::from(format!("{}.hgtmp", destination.display()));
                        let _ = fs::remove_file(&temp_path);

                        // 同卷 rename 零拷贝；跨卷（用户把 launcher_tmp 指到别的盘）才复制
                        if fs::rename(source_path, &temp_path).is_err() {
                            fs::copy(source_path, &temp_path).map_err(|e| {
                                format!("Copy {}: {}", source_path.display(), e)
                            })?;
                            let _ = fs::remove_file(source_path);
                        }

                        let written =
                            fs::metadata(&temp_path).map(|m| m.len()).unwrap_or(u64::MAX);
                        if written != *size {
                            let _ = fs::remove_file(&temp_path);
                            return Err(format!(
                                "Applied file size mismatch for {}: expected {}, got {}",
                                relative.display(),
                                size,
                                written
                            ));
                        }
                        fs::rename(&temp_path, &destination).map_err(|e| {
                            format!("Replace installed file {}: {}", relative.display(), e)
                        })?;
                        Ok(*size)
                    })();

                    match result {
                        Ok(bytes) => {
                            let done_bytes = copied.fetch_add(bytes, Ordering::Relaxed) + bytes;
                            // `file_index` 必须是**已完成条目数**（单调递增），不能是任务序号：
                            // 并行下任务序号是乱序跳动的（0,7,1,9,…），前端拿它做差分
                            // 会算出「10744859 文件/秒」这种荒谬速度。
                            let completed = done_files.fetch_add(1, Ordering::Relaxed) + 1;
                            progress_callback(DownloadProgress {
                                downloaded: done_bytes,
                                total: total_bytes,
                                stage: InstallStage::Applying.as_str().to_string(),
                                current_file: Some(relative.to_string_lossy().to_string()),
                                file_index: completed,
                                file_count: total_files,
                                verified_bytes: 0,
                            });
                        }
                        Err(error) => {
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
            return Err("Archive installation cancelled".to_string());
        }

        self.remove_deleted_files(extracted_dir, install_dir)?;
        Ok(())
    }

    /// 按包内 `delete_files.txt` 删除安装目录里的旧文件（官方 `CCopyGameFile` 的行为）
    pub(super) fn remove_deleted_files(&self, extracted_dir: &Path, install_dir: &Path) -> Result<(), String> {
        let list_path = extracted_dir.join(ARCHIVE_DELETE_LIST);
        if !list_path.is_file() {
            return Ok(());
        }
        let content = match hg_crypto::decrypt_file_to_string(&list_path.to_string_lossy()) {
            Ok(text) => text,
            Err(_) => fs::read_to_string(&list_path)
                .map_err(|e| format!("Read {}: {}", ARCHIVE_DELETE_LIST, e))?,
        };
        let mut removed = 0usize;
        let mut skipped = 0usize;
        // 先筛选，再并行删除（删除彼此独立，串行删在上千条目时会明显拖尾）
        let mut targets: Vec<PathBuf> = Vec::new();
        for relative in parse_delete_list(&content) {
            let relative = relative.trim_start_matches("./");
            if Self::validate_path(relative).is_err() {
                skipped += 1;
                continue;
            }
            // Never let an archive delete list touch our own work area: `launcher_tmp`
            // lives INSIDE the install dir, and a malformed/legacy list could otherwise
            // wipe in-progress downloads or a verified preload payload.
            if relative
                .replace('\\', "/")
                .split('/')
                .next()
                .map(|first| first.eq_ignore_ascii_case(LAUNCHER_TMP_DIR))
                .unwrap_or(false)
            {
                tracing::warn!(
                    "[apply] Ignoring delete entry inside {}: {}",
                    LAUNCHER_TMP_DIR,
                    relative
                );
                skipped += 1;
                continue;
            }
            targets.push(install_dir.join(relative));
        }
        if !targets.is_empty() {
            let workers = crate::services::game_launcher_service::MAX_DEPLOY_WORKERS
                .min(targets.len().max(1));
            let next = AtomicUsize::new(0);
            let counter = AtomicUsize::new(0);
            std::thread::scope(|scope| {
                for _ in 0..workers {
                    scope.spawn(|| loop {
                        if DOWNLOAD_CANCELLED.load(Ordering::Relaxed) {
                            return;
                        }
                        let index = next.fetch_add(1, Ordering::Relaxed);
                        let Some(target) = targets.get(index) else {
                            return;
                        };
                        if target.is_file() {
                            match fs::remove_file(target) {
                                Ok(()) => {
                                    counter.fetch_add(1, Ordering::Relaxed);
                                }
                                Err(e) => tracing::warn!(
                                    "[apply] Failed to delete {}: {}",
                                    target.display(),
                                    e
                                ),
                            }
                        }
                    });
                }
            });
            removed = counter.load(Ordering::Relaxed);
        }
        if removed > 0 || skipped > 0 {
            tracing::info!(
                "[apply] delete_files.txt: removed={}, skipped={}",
                removed,
                skipped
            );
        }
        Ok(())
    }

    /// 读取包内自带的新版清单（`game_files`，固定 AES-256-CBC 加密的 NDJSON）。
    ///
    /// 官方补丁/预下载包都会带上它（与远端 `files/game_files` 内容一致）；解不开或解析失败时
    /// 返回 `None`，由调用方回退到远端清单。
    pub(super) fn read_archive_manifest(extracted_dir: &Path) -> Option<(Vec<ManifestFile>, String)> {
        let path = extracted_dir.join("game_files");
        if !path.is_file() {
            return None;
        }
        let bytes = fs::read(&path).ok()?;
        let sha256 = hg_crypto::sha256_hex(&bytes);
        let text = hg_crypto::decrypt_bytes_to_string(&bytes).ok()?;
        match Self::parse_manifest(&text) {
            Ok(files) if !files.is_empty() => Some((files, sha256)),
            _ => None,
        }
    }

    /// 用包内 `package_files` 校验解压产物。
    ///
    /// 逆向依据：官方补丁/预下载包内同时带 `game_files`（新版清单）与 `package_files`
    /// （**本包文件清单**，同样是"固定 AES-256-CBC 加密的 NDJSON"；实测本机阿米娅安装目录
    /// 里那份 510,176 字节 / 3115 条，解密后即 `{"path","md5","size"}` 行）。
    /// 这里只校验"解压目录里确实存在"的条目：不匹配说明包本身损坏，宁可不铺；
    /// 不在包内的条目（属其它分卷）直接跳过，避免误报。
    /// 解压产物的**轻量**自检：按包内 `package_files` 的清单逐条比对**长度**。
    ///
    /// 与已被取代的 `verify_archive_package_files` 的区别是关键：
    /// 那个版本会把解压目录整个重读一遍算 MD5（实测 8.6 GB 纯读，占部署总 IO
    /// 的三分之一），而它能发现的问题——解压产物内容损坏 / 坏包——在部署收尾的
    /// `reconcile_with_manifest` 与「校验完整性」里本来就会按最终清单再校验一次。
    ///
    /// 这里只 `stat`，成本是 O(条目数) 且不读任何文件内容；长度不符（解压被截断、
    /// 分卷缺失导致的半截文件）仍然当场失败，不会把坏包铺进游戏目录。
    pub(super) fn check_extracted_sizes(extracted_dir: &Path) -> Result<usize, String> {
        let path = extracted_dir.join("package_files");
        if !path.is_file() {
            return Ok(0);
        }
        let bytes = fs::read(&path).map_err(|e| format!("Read package_files: {}", e))?;
        let text = match hg_crypto::decrypt_bytes_to_string(&bytes) {
            Ok(text) => text,
            Err(_) => {
                fs::read_to_string(&path).map_err(|e| format!("Read package_files: {}", e))?
            }
        };
        let entries = match Self::parse_manifest(&text) {
            Ok(entries) => entries,
            Err(error) => {
                tracing::warn!(
                    "[archive] package_files not parseable, skipping size check: {}",
                    error
                );
                return Ok(0);
            }
        };

        let mut checked = 0usize;
        let mut bad: Vec<String> = Vec::new();
        for entry in &entries {
            let candidate = extracted_dir.join(&entry.path);
            let Ok(meta) = fs::metadata(&candidate) else {
                // 包里没有该条目是正常的（只校验存在的）
                continue;
            };
            checked += 1;
            if meta.len() as i64 != entry.size {
                if bad.len() < 5 {
                    bad.push(format!(
                        "{} (expected {} B, got {} B)",
                        entry.path,
                        entry.size,
                        meta.len()
                    ));
                }
            }
        }
        if !bad.is_empty() {
            return Err(format!(
                "Extracted content failed size check: {} file(s) mismatch, e.g. {}",
                bad.len(),
                bad.join(", ")
            ));
        }
        Ok(checked)
    }

    /// （保留）按包内 `package_files` 逐条校验 MD5。
    ///
    /// 部署主链路已改用 [`Self::check_extracted_sizes`]：全量重读一遍解压目录
    /// 的代价太高，而收尾的统一校验能覆盖同样的风险。这个函数保留给需要
    /// 严格自检的诊断/工具场景。
    #[allow(dead_code)]
    pub(super) fn verify_archive_package_files(extracted_dir: &Path) -> Result<usize, String> {
        let path = extracted_dir.join("package_files");
        if !path.is_file() {
            return Ok(0);
        }
        let bytes = fs::read(&path).map_err(|e| format!("Read package_files: {}", e))?;
        let text = match hg_crypto::decrypt_bytes_to_string(&bytes) {
            Ok(text) => text,
            // 少数形态可能是明文清单
            Err(_) => {
                fs::read_to_string(&path).map_err(|e| format!("Read package_files: {}", e))?
            }
        };
        let entries = match Self::parse_manifest(&text) {
            Ok(entries) => entries,
            Err(error) => {
                tracing::warn!(
                    "[archive] package_files not parseable, skipping check: {}",
                    error
                );
                return Ok(0);
            }
        };

        let mut checked = 0usize;
        let mut bad = 0usize;
        let mut samples: Vec<String> = Vec::new();
        for entry in &entries {
            let candidate = extracted_dir.join(&entry.path);
            if !candidate.is_file() {
                continue;
            }
            checked += 1;
            if !hg_crypto::verify_md5(&candidate.to_string_lossy(), &entry.md5).unwrap_or(false) {
                bad += 1;
                if samples.len() < 5 {
                    samples.push(entry.path.clone());
                }
            }
        }
        if bad > 0 {
            return Err(format!(
                "Archive content failed package_files MD5 check: {} of {} checked file(s) mismatch, e.g. {}",
                bad,
                checked,
                samples.join(", ")
            ));
        }
        Ok(checked)
    }
}
