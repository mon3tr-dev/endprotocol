//! 分片下载实测探针：对真实 CDN 跑一遍 `download_sliced`，核对：
//!   1. 产物 MD5 与官方 `patch.patches[].md5` 一致；
//!   2. 服务端确实返回 206（说明分片真的生效，而不是悄悄退化成单连接）；
//!   3. 分片数、总耗时与吞吐。
//!
//! 用法：
//! ```powershell
//! cargo run --example slice_probe -- <url> <expected_md5> <size> <slices> <out_dir>
//! ```

use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::Instant;

use endprotocol_lib::utils::slice_download::{download_sliced, SliceOptions};

#[tokio::main]
async fn main() -> Result<(), String> {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 6 {
        return Err("用法: slice_probe <url> <expected_md5> <size> <slices> <out_dir>".to_string());
    }
    let url = &args[1];
    let expected_md5 = &args[2];
    let size: u64 = args[3].parse().map_err(|e| format!("size: {e}"))?;
    let slices: usize = args[4].parse().map_err(|e| format!("slices: {e}"))?;
    let out_dir = &args[5];

    std::fs::create_dir_all(out_dir).map_err(|e| format!("mkdir: {e}"))?;
    let dest = format!("{}/sliced.bin", out_dir.trim_end_matches(['/', '\\']));

    let client = endprotocol_lib::utils::http_client::create_client();
    let counter = Arc::new(std::sync::atomic::AtomicU64::new(0));
    // `download_sliced` 要求 `&'static AtomicBool`（生产代码里由进程级静态量提供）。
    // 探针程序只跑一次，直接泄漏一个即可，进程退出时由 OS 回收。
    let cancelled: &'static AtomicBool = Box::leak(Box::new(AtomicBool::new(false)));

    println!("url      = {}", &url.split('?').next().unwrap_or(url));
    println!("expected = {expected_md5} ({size} bytes), slices={slices}");

    let started = Instant::now();
    let result = download_sliced(
        &client,
        url,
        &dest,
        size,
        counter.clone(),
        cancelled,
        SliceOptions {
            slices_per_file: slices,
            resume: false,
            ..SliceOptions::default()
        },
    )
    .await;
    let elapsed = started.elapsed();

    match result {
        Ok(Some(outcome)) => {
            let actual = md5_file(&dest)?;
            let throughput = outcome.written as f64 / elapsed.as_secs_f64() / (1024.0 * 1024.0);
            println!(
                "SLICED OK: {} bytes (total {}) in {elapsed:?} ({throughput:.1} MiB/s)",
                outcome.written, outcome.total
            );
            println!("md5      = {actual}");
            println!(
                "MATCH    = {}",
                actual.eq_ignore_ascii_case(expected_md5)
            );
            println!("counter  = {}", counter.load(std::sync::atomic::Ordering::Relaxed));
            if !actual.eq_ignore_ascii_case(expected_md5) {
                return Err("MD5 mismatch".to_string());
            }
            Ok(())
        }
        Ok(None) => {
            println!("FALLBACK: server does not support slicing for this URL");
            Ok(())
        }
        Err(e) => Err(e),
    }
}

fn md5_file(path: &str) -> Result<String, String> {
    use std::io::Read;
    let mut file = std::fs::File::open(path).map_err(|e| format!("open: {e}"))?;
    // 复用生产实现里的分块 MD5（不把大文件整读进内存）
    let mut hasher = <md5::Md5 as digest::Digest>::new();
    let mut buffer = vec![0u8; 4 * 1024 * 1024];
    loop {
        let read = file.read(&mut buffer).map_err(|e| format!("read: {e}"))?;
        if read == 0 {
            break;
        }
        digest::Digest::update(&mut hasher, &buffer[..read]);
    }
    Ok(hex::encode(digest::Digest::finalize(hasher)))
}
