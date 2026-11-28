//! 部署性能基准：用真实补丁 + 真实 base 跑 `apply_patch_files`，
//! 报告吞吐与读放大，定位「硬盘高读低写 + CPU 满载」。
//!
//! 用法：
//! ```powershell
//! cargo run --release --example deploy_bench -- <base> <patch> <out>
//! ```

use std::time::Instant;

fn main() -> Result<(), String> {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 4 {
        return Err("用法: deploy_bench <base> <patch> <out>".to_string());
    }
    let base = std::path::Path::new(&args[1]);
    let patch = std::path::Path::new(&args[2]);
    let out = std::path::Path::new(&args[3]);

    let base_len = std::fs::metadata(base)
        .map_err(|e| format!("stat base: {e}"))?
        .len();
    let patch_len = std::fs::metadata(patch)
        .map_err(|e| format!("stat patch: {e}"))?
        .len();
    println!(
        "base={:.1} MiB patch={:.1} MiB",
        base_len as f64 / 1048576.0,
        patch_len as f64 / 1048576.0
    );

    let started = Instant::now();
    let (written, md5) = endprotocol_lib::utils::hpatch::apply_patch_files(base, patch, out)?;
    let elapsed = started.elapsed();
    let mbps = written as f64 / elapsed.as_secs_f64() / 1048576.0;
    println!(
        "wrote {written} bytes in {elapsed:.2?} ({mbps:.1} MiB/s), md5={md5}"
    );
    println!(
        "IO: read {:.1} MiB (base) + {:.1} MiB (patch), wrote {:.1} MiB",
        base_len as f64 / 1048576.0,
        patch_len as f64 / 1048576.0,
        written as f64 / 1048576.0
    );
    Ok(())
}
