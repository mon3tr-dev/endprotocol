//! 并发 hpatch 基准：验证「部署并发越高越慢」的竞争假设。
//!
//! 用法：deploy_bench_mt <base> <patch> <outdir> <threads>
use std::path::PathBuf;
use std::time::Instant;

fn main() -> Result<(), String> {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 5 {
        return Err("用法: deploy_bench_mt <base> <patch> <outdir> <threads>".to_string());
    }
    let base = PathBuf::from(&args[1]);
    let patch = PathBuf::from(&args[2]);
    let outdir = PathBuf::from(&args[3]);
    let threads: usize = args[4].parse().map_err(|e| format!("threads: {e}"))?;
    std::fs::create_dir_all(&outdir).map_err(|e| format!("mkdir: {e}"))?;

    let started = Instant::now();
    std::thread::scope(|scope| {
        for i in 0..threads {
            let base = base.clone();
            let patch = patch.clone();
            let out = outdir.join(format!("out_{i}.bin"));
            scope.spawn(move || {
                let t = Instant::now();
                let res = endprotocol_lib::utils::hpatch::apply_patch_files(&base, &patch, &out);
                match res {
                    Ok((written, _)) => println!(
                        "  thread {i}: {written} bytes in {:?} ({:.1} MiB/s)",
                        t.elapsed(),
                        written as f64 / t.elapsed().as_secs_f64() / 1048576.0
                    ),
                    Err(e) => println!("  thread {i}: FAILED {e}"),
                }
            });
        }
    });
    let elapsed = started.elapsed();

    let total: u64 = (0..threads)
        .map(|i| {
            std::fs::metadata(outdir.join(format!("out_{i}.bin")))
                .map(|m| m.len())
                .unwrap_or(0)
        })
        .sum();
    println!(
        "threads={threads} total={:.1} MiB in {elapsed:.2?} => {:.1} MiB/s aggregate",
        total as f64 / 1048576.0,
        total as f64 / elapsed.as_secs_f64() / 1048576.0
    );
    Ok(())
}
