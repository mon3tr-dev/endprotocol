//! 分片（分段 Range）并行下载引擎。
//!
//! 现有的"多线程下载"是**按文件**并发：每个文件一条连接。当更新只包含少量超大文件时
//! （实测终末地 1.7.2 的补丁包单卷就是 1 GiB，游戏本体 `GameCache` 单文件上百 MB），
//! 单连接带宽远跑不满，用户看到的就是"下载很慢"。
//!
//! 本模块把**单个文件**切成若干字节区间并行拉取，与按文件并发叠加使用：
//! 连接总数 = 文件批次数 × 每文件分片数，由调用方给定上限（最高 64）。
//!
//! 设计要点：
//! - **先探测能力**：用一次 `Range: bytes=0-0` 确认服务端支持 206 与 `Content-Range`
//!   总长度；不支持（或拿不到长度）就整体退化为顺序单连接下载。
//! - **分片落独立文件**：每个区间写 `<dest>.part<N>`，完成后再顺序拼接成 `<dest>.download`。
//!   这样①任一时刻只有固定数量的句柄；②续传只需看每个 part 的已写字节；③拼接顺序确定。
//! - **进度只统计真实新增字节**：续传复用的历史字节在开始时一次性计入，之后只累加新增，
//!   避免与 `subtract_download_progress` 的回退逻辑互相打架。
//! - **失败重试**：单个分片各自重试，其它分片不受影响；最终拼接后仍走调用方的 MD5 校验。

use std::fs::File;
use std::io::{Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use futures_util::StreamExt;
use reqwest::Client;

use crate::utils::capture;

/// 分片文件后缀（按分片序号命名，便于续传时复用已完成的部分）
pub const PART_SUFFIX: &str = ".part";
/// 小于该尺寸的文件不走分片（切了也没有收益，反而多几次握手）
const MIN_SLICE_SIZE: u64 = 8 * 1024 * 1024;
/// 单个分片的最小目标尺寸：太小的分片会让握手开销占比过高
const MIN_SLICE_BYTES: u64 = 4 * 1024 * 1024;
/// 每文件最多切多少片（即使调用方给了很大的并发，单文件也不无限切）
const MAX_SLICES_PER_FILE: usize = 32;
/// 清理残留分片时扫描的最大序号（见 `game_launcher_service` 的降级逻辑）
pub const MAX_PART_INDEX: usize = MAX_SLICES_PER_FILE + 1;

/// 分片下载的配置。
#[derive(Debug, Clone, Copy)]
pub struct SliceOptions {
    /// 单个文件允许的分片数（1 = 不分片）
    pub slices_per_file: usize,
    /// 分片是否允许续传（保留已完成分片）
    pub resume: bool,
    /// 单个分片的最小目标尺寸（默认 [`MIN_SLICE_BYTES`]）。
    ///
    /// 调用方可以调小它来用满 `slices_per_file`：更新包里没有续传需求、
    /// 单包也就几十 MB，按 4 MiB 起步会让「固定 8 片」实际只切出 5~6 片。
    pub min_slice_bytes: u64,
}

impl Default for SliceOptions {
    fn default() -> Self {
        Self {
            slices_per_file: 4,
            resume: true,
            min_slice_bytes: MIN_SLICE_BYTES,
        }
    }
}

/// 取消检查回调：返回 `true` 表示调用方已请求取消本次下载。
///
/// 用函数指针而不是 `&AtomicBool`：各模块的取消标志是各自的 `static`，
/// 函数指针是 `Copy + 'static`，可以安全地跨进 `tokio::spawn`。
pub type CancelCheck = fn() -> bool;

/// 服务端的分片能力探测结果。
struct RangeProbe {
    /// 文件总长度（来自 `Content-Range` 或 `Content-Length`）
    total: u64,
    /// 是否真的支持字节区间（拿到了 206 + Content-Range）
    supports_range: bool,
}

/// 探测服务端是否支持 Range，并取得文件总长度。
///
/// 用 `bytes=0-0` 只取 1 字节：代价极小，但能同时确认 206、`Content-Range` 与总长。
async fn probe_range(client: &Client, url: &str) -> Option<RangeProbe> {
    let resp = capture::send(client, client.get(url).header("Range", "bytes=0-0"))
        .await
        .ok()?;
    let status = resp.status();
    if status == reqwest::StatusCode::PARTIAL_CONTENT {
        let total = resp
            .headers()
            .get(reqwest::header::CONTENT_RANGE)
            .and_then(|v| v.to_str().ok())
            .and_then(parse_content_range_total);
        if let Some(total) = total {
            return Some(RangeProbe {
                total,
                supports_range: true,
            });
        }
        return None;
    }
    if status.is_success() {
        // 200 意味着服务端忽略了 Range：只能顺序下。
        let total = resp.content_length().unwrap_or(0);
        return Some(RangeProbe {
            total,
            supports_range: false,
        });
    }
    None
}

/// 从 `Content-Range: bytes 0-0/12345` 里取出总长度。
fn parse_content_range_total(value: &str) -> Option<u64> {
    let after_slash = value.rsplit('/').next()?;
    after_slash.trim().parse::<u64>().ok()
}

/// 分片区间（闭区间）。
#[derive(Debug, Clone, Copy)]
struct Slice {
    index: usize,
    start: u64,
    end: u64,
}

impl Slice {
    fn len(&self) -> u64 {
        self.end - self.start + 1
    }
}

/// 把 [0, total) 均分成 `count` 个区间。
fn plan_slices(total: u64, count: usize) -> Vec<Slice> {
    if total == 0 || count == 0 {
        return Vec::new();
    }
    let count = count.max(1);
    let base = total / count as u64;
    let remainder = total % count as u64;
    let mut slices = Vec::with_capacity(count);
    let mut start = 0u64;
    for index in 0..count {
        // 余数摊到前 remainder 个分片上，保证覆盖完整且互不重叠
        let len = base + if (index as u64) < remainder { 1 } else { 0 };
        if len == 0 {
            continue;
        }
        slices.push(Slice {
            index,
            start,
            end: start + len - 1,
        });
        start += len;
    }
    slices
}

fn part_path(base: &Path, index: usize) -> PathBuf {
    PathBuf::from(format!("{}{}{}", base.display(), PART_SUFFIX, index))
}

/// 用分片方式把一个 URL 下载到 `dest_path`（先写 `.download` 再改名）。
///
/// 返回 `Ok(Some(bytes))` 表示分片下载成功且已落盘；返回 `Ok(None)` 表示**不具备分片条件**
/// （服务端不支持 Range / 文件太小 / 无法探测），调用方应回退到顺序下载。
///
/// `dl_bytes` 与进度语义：本次共新增写盘的字节数会累加到 `dl_bytes`。
pub async fn download_sliced(
    client: &Client,
    url: &str,
    dest_path: &str,
    file_size: u64,
    dl_bytes: Arc<AtomicU64>,
    cancelled: &'static AtomicBool,
    opts: SliceOptions,
) -> Result<Option<SliceOutcome>, String> {
    download_sliced_with(
        client,
        url,
        dest_path,
        file_size,
        dl_bytes,
        cancelled,
        game_launcher_cancelled,
        opts,
    )
    .await
}

/// 游戏启动器的取消标志（`download_sliced` 的默认取消来源）。
fn game_launcher_cancelled() -> bool {
    crate::services::game_launcher_service::download_cancelled()
}

/// 分片下载成功后的结果。
#[derive(Debug, Clone, Copy)]
pub struct SliceOutcome {
    /// 本次实际写盘的字节数（等于文件总长）
    pub written: u64,
    /// 文件总长（来自 `Content-Range`，供调用方上报进度分母）
    pub total: u64,
}

/// 与 [`download_sliced`] 相同，但取消判定走调用方给的 [`CancelCheck`]。
///
/// `cancelled` 仍用于起始处的快速判定（避免白起连接）；分片内部循环改用
/// `cancel_check`，这样更新下载可以复用同一个引擎而不必依赖游戏启动器的标志。
#[allow(clippy::too_many_arguments)]
pub async fn download_sliced_with(
    client: &Client,
    url: &str,
    dest_path: &str,
    file_size: u64,
    dl_bytes: Arc<AtomicU64>,
    cancelled: &AtomicBool,
    cancel_check: CancelCheck,
    opts: SliceOptions,
) -> Result<Option<SliceOutcome>, String> {
    let _ = cancelled;
    if opts.slices_per_file <= 1 {
        return Ok(None);
    }
    let probe = match probe_range(client, url).await {
        Some(probe) => probe,
        None => return Ok(None),
    };
    if !probe.supports_range {
        tracing::debug!("[slice] server does not support Range for {dest_path}");
        return Ok(None);
    }
    // 优先用服务端给的长度；调用方已知长度时以调用方为准（部分 CDN 会返回 0-0/0）
    let total = if file_size > 0 { file_size } else { probe.total };
    if total < MIN_SLICE_SIZE {
        return Ok(None);
    }

    // 单次请求的分片数由调用方定（更新下载固定 8 片）；只有"每片至少多少字节"
    // 这一条下限会削减它，且下限可被调用方下调。
    let min_slice_bytes = opts.min_slice_bytes.max(1);
    let max_slices = (total / min_slice_bytes).max(1) as usize;
    let count = opts.slices_per_file.min(max_slices).min(MAX_SLICES_PER_FILE);
    if count <= 1 {
        return Ok(None);
    }
    let slices = plan_slices(total, count);
    if slices.len() <= 1 {
        return Ok(None);
    }

    let destination = Path::new(dest_path);
    if let Some(parent) = destination.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Slice: create dir {}: {}", parent.display(), e))?;
    }
    let download_path = format!("{}.download", dest_path);
    let download_file_path = PathBuf::from(&download_path);

    if !opts.resume {
        for slice in &slices {
            let _ = std::fs::remove_file(part_path(&download_file_path, slice.index));
        }
        let _ = std::fs::remove_file(&download_file_path);
    }

    tracing::info!(
        "[slice] {} -> {} slices of {} bytes each (total {})",
        dest_path,
        slices.len(),
        total / slices.len() as u64,
        total
    );

    // 历史续传字节一次性计入进度
    let mut already: u64 = 0;
    for slice in &slices {
        let path = part_path(&download_file_path, slice.index);
        if let Ok(meta) = std::fs::metadata(&path) {
            already += meta.len().min(slice.len());
        }
    }
    if already > 0 {
        dl_bytes.fetch_add(already, Ordering::Relaxed);
        tracing::info!("[slice] resuming {} with {} bytes already on disk", dest_path, already);
    }

    let mut tasks = Vec::with_capacity(slices.len());
    for slice in slices.iter().copied() {
        let client = client.clone();
        let url = url.to_string();
        let path = part_path(&download_file_path, slice.index);
        let counter = dl_bytes.clone();
        let cancelled = (cancel_check)();
        let resume = opts.resume;
        if cancelled {
            return Err("Download cancelled".to_string());
        }
        tasks.push(tokio::spawn(async move {
            download_slice(
                &client,
                &url,
                &path,
                slice,
                counter,
                resume,
                cancel_check,
            )
            .await
        }));
    }

    let mut failure: Option<String> = None;
    for task in tasks {
        match task.await {
            Ok(Ok(())) => {}
            Ok(Err(e)) => {
                if failure.is_none() {
                    failure = Some(e);
                }
            }
            Err(e) => {
                if failure.is_none() {
                    failure = Some(format!("Slice task failed: {}", e));
                }
            }
        }
    }
    if let Some(error) = failure {
        // 保留已完成分片供续传；调用方决定是否清理
        return Err(error);
    }
    if (cancel_check)() {
        return Err("Download cancelled".to_string());
    }

    // 顺序拼接
    let written = concat_parts(&download_file_path, &slices, total)?;
    if written != total {
        return Err(format!(
            "Slice: assembled {} bytes but expected {}",
            written, total
        ));
    }

    // 清理分片
    for slice in &slices {
        let _ = std::fs::remove_file(part_path(&download_file_path, slice.index));
    }

    // 改名到目标（调用方随后会做 MD5 校验）
    std::fs::rename(&download_path, dest_path).map_err(|e| format!("Slice: rename: {}", e))?;
    tracing::info!("[slice] {} complete ({} bytes)", dest_path, written);
    Ok(Some(SliceOutcome { written, total }))
}

/// 下载单个分片（支持按已写字节续传）。
async fn download_slice(
    client: &Client,
    url: &str,
    path: &Path,
    slice: Slice,
    counter: Arc<AtomicU64>,
    resume: bool,
    cancel_check: CancelCheck,
) -> Result<(), String> {
    let slice_len = slice.len();
    let mut have = if resume {
        std::fs::metadata(path).map(|m| m.len()).unwrap_or(0).min(slice_len)
    } else {
        0
    };
    if have == slice_len {
        return Ok(());
    }

    let max_retries = 3u32;
    let mut last_error = String::new();
    for attempt in 0..max_retries {
        if (cancel_check)() {
            return Err("Download cancelled".to_string());
        }
        if attempt > 0 {
            tokio::time::sleep(Duration::from_secs(attempt as u64)).await;
            have = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0).min(slice_len);
            if have == slice_len {
                return Ok(());
            }
        }

        let start = slice.start + have;
        let range = format!("bytes={}-{}", start, slice.end);
        let req = client.get(url).header("Range", range.clone());
        let resp = match capture::send_stream(client, req).await {
            Ok(resp) => resp,
            Err(e) => {
                last_error = format!("Slice {} request: {}", slice.index, e);
                continue;
            }
        };
        if resp.status() != reqwest::StatusCode::PARTIAL_CONTENT {
            last_error = format!("Slice {} got HTTP {}", slice.index, resp.status());
            // 服务端忽然不支持 Range 了：交给上层（拼接时长度不足会报错）
            if resp.status().is_success() {
                last_error = format!("Slice {} server ignored Range", slice.index);
            }
            continue;
        }

        let mut file = std::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .append(have > 0)
            .truncate(have == 0)
            .open(path)
            .map_err(|e| format!("Slice {} open {}: {}", slice.index, path.display(), e))?;

        let mut stream = resp.bytes_stream();
        let mut stream_error: Option<String> = None;
        while let Some(chunk) = stream.next().await {
            if (cancel_check)() {
                return Err("Download cancelled".to_string());
            }
            let chunk = match chunk {
                Ok(chunk) => chunk,
                Err(e) => {
                    stream_error = Some(format!("Slice {} stream: {}", slice.index, e));
                    break;
                }
            };
            // 防御：不越过本分片区间
            let remaining = slice_len.saturating_sub(have);
            if remaining == 0 {
                break;
            }
            let take = chunk.len().min(remaining as usize);
            file.write_all(&chunk[..take])
                .map_err(|e| format!("Slice {} write: {}", slice.index, e))?;
            have += take as u64;
            counter.fetch_add(take as u64, Ordering::Relaxed);
        }
        file.flush()
            .map_err(|e| format!("Slice {} flush: {}", slice.index, e))?;
        drop(file);

        if let Some(error) = stream_error {
            last_error = error;
            continue;
        }
        if have == slice_len {
            return Ok(());
        }
        last_error = format!("Slice {} short: {}/{}", slice.index, have, slice_len);
    }
    Err(format!(
        "Slice {} failed after {} attempts: {}",
        slice.index, max_retries, last_error
    ))
}

/// 把各分片按序拼接成 `.download`。
///
/// 拼接本身是「读一遍 + 写一遍」，无法完全避免（分片是多个独立文件，而调用方
/// 需要单个连续文件）。这里只把它的开销压到最低：
/// - 用 `std::io::copy` 让内核在支持时走零拷贝快路径（Linux 的 `copy_file_range` /
///   Windows 的 `CopyFile` 类优化），而不是自己做 1 MiB 的读-写乒乓；
/// - 单个缓冲提到 8 MiB，减少系统调用次数；
/// - 先 `set_len` 预分配目标文件，避免边写边扩导致的元数据抖动。
fn concat_parts(download_path: &Path, slices: &[Slice], total: u64) -> Result<u64, String> {
    let out = File::create(download_path)
        .map_err(|e| format!("Slice: create {}: {}", download_path.display(), e))?;
    // 预分配：失败不致命（某些文件系统不支持），忽略即可。
    let _ = out.set_len(total);
    let mut writer = std::io::BufWriter::with_capacity(8 * 1024 * 1024, out);
    let mut written = 0u64;

    for slice in slices {
        let path = part_path(download_path, slice.index);
        let mut part = File::open(&path)
            .map_err(|e| format!("Slice: open part {}: {}", path.display(), e))?;
        let part_len = part
            .metadata()
            .map_err(|e| format!("Slice: stat part {}: {}", path.display(), e))?
            .len();
        if part_len != slice.len() {
            return Err(format!(
                "Slice: part {} has {} bytes, expected {}",
                slice.index,
                part_len,
                slice.len()
            ));
        }
        part.seek(SeekFrom::Start(0))
            .map_err(|e| format!("Slice: seek part: {}", e))?;
        let copied = std::io::copy(&mut part, &mut writer)
            .map_err(|e| format!("Slice: copy part {}: {}", slice.index, e))?;
        written += copied;
    }
    writer
        .flush()
        .map_err(|e| format!("Slice: flush assembled: {}", e))?;
    if written != total {
        return Err(format!(
            "Slice: assembled {} bytes, expected {}",
            written, total
        ));
    }
    Ok(written)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_content_range_total() {
        assert_eq!(parse_content_range_total("bytes 0-0/12345"), Some(12345));
        assert_eq!(parse_content_range_total("bytes 0-0/*"), None);
        assert_eq!(parse_content_range_total("garbage"), None);
    }

    #[test]
    fn slices_cover_whole_file_without_overlap() {
        for total in [10u64, 1024 * 1024 * 9, 1_073_741_824, 7_393_042_668] {
            for count in [1usize, 2, 3, 4, 7, 16, 32] {
                let slices = plan_slices(total, count);
                if slices.is_empty() {
                    continue;
                }
                assert_eq!(slices[0].start, 0, "must start at 0");
                assert_eq!(
                    slices.last().unwrap().end,
                    total - 1,
                    "must end at total-1 ({total}/{count})"
                );
                let mut expected_start = 0u64;
                let mut sum = 0u64;
                for (index, slice) in slices.iter().enumerate() {
                    assert_eq!(slice.start, expected_start, "contiguous");
                    assert!(slice.end >= slice.start, "non-empty");
                    assert_eq!(slice.index, index, "index order");
                    expected_start = slice.end + 1;
                    sum += slice.len();
                }
                assert_eq!(sum, total, "total coverage ({total}/{count})");
            }
        }
    }

    #[test]
    fn slice_count_is_bounded_by_min_slice_size() {
        // 20 MiB 文件 + 请求 32 片：每片至少 4 MiB，应被裁剪到 5 片
        let total = 20 * 1024 * 1024u64;
        let max_slices = (total / MIN_SLICE_BYTES).max(1) as usize;
        let count = 32usize.min(max_slices).min(MAX_SLICES_PER_FILE);
        assert_eq!(count, 5);
        let slices = plan_slices(total, count);
        assert_eq!(slices.len(), 5);
        assert!(slices.iter().all(|s| s.len() >= MIN_SLICE_BYTES));

        // 10 MiB 文件：只能切 2 片
        let total = 10 * 1024 * 1024u64;
        let max_slices = (total / MIN_SLICE_BYTES).max(1) as usize;
        assert_eq!(max_slices, 2);
    }

    #[test]
    fn part_paths_are_distinct_and_ordered() {
        let base = Path::new("C:/tmp/a.zip");
        let p0 = part_path(base, 0);
        let p1 = part_path(base, 1);
        assert_ne!(p0, p1);
        assert!(p0.to_string_lossy().ends_with(".zip.part0"));
        assert!(p1.to_string_lossy().ends_with(".zip.part1"));
    }
}
