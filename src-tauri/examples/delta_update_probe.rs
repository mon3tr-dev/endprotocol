//! 端到端验证工具：让真实的 `install_or_update` 跑在**测试用游戏目录副本**上。
//!
//! 用途：确认「更新只下补丁」——即走 V2 差量路径（hpatch），而不是回退到整包/清单全量下载。
//!
//! 用法：
//! ```powershell
//! cargo run --example delta_update_probe -- "E:\Endfield Game - Copy"
//! ```
//!
//! 行为：
//! 1. 打印本地版本与远端版本；
//! 2. 调用 `install_or_update`（与 app 完全同一条链路）；
//! 3. 汇总进度事件里出现过的最大 `total`，用来证明下载量是补丁量级而不是全量；
//! 4. 结束后打印安装目录里 `config.ini` 解出的版本。
//!
//! 跑之前请确认测试目录有还原点（本项目用
//! `F:\_restorepoints\endfield-copy\manifest.tsv` + 同目录 `manifest.tsv`）。

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use endprotocol_lib::models::game::{DownloadProgress, GameChannel};
use endprotocol_lib::services::game_launcher_service::GameLauncherService;

#[tokio::main]
async fn main() -> Result<(), String> {
    let install_path = std::env::args()
        .nth(1)
        .ok_or_else(|| "用法: delta_update_probe <install_path>".to_string())?;
    let channel = GameChannel::Official;

    println!("== install path: {install_path}");
    println!("== channel: {channel:?}");

    let service = Arc::new(GameLauncherService::new());
    let status = service.check_status(&channel, &install_path).await?;
    println!("== local version : {:?}", status.local_version);
    println!("== remote version: {:?}", status.remote_version);
    println!("== has_update    : {}", status.has_update);

    if !status.has_update {
        println!("== nothing to do (already up to date)");
        return Ok(());
    }

    let max_total = Arc::new(AtomicU64::new(0));
    let stages = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
    let max_total_cb = max_total.clone();
    let stages_cb = stages.clone();
    let last_emit = Arc::new(std::sync::Mutex::new(std::time::Instant::now()));

    let progress = Arc::new(move |p: DownloadProgress| {
        if p.total > max_total_cb.load(Ordering::Relaxed) {
            max_total_cb.store(p.total, Ordering::Relaxed);
        }
        {
            let mut list = stages_cb.lock().unwrap();
            if list.last().map(|s| s != &p.stage).unwrap_or(true) {
                list.push(p.stage.clone());
                println!(
                    "[stage] {} (total={}, downloaded={}, files={}/{})",
                    p.stage, p.total, p.downloaded, p.file_index, p.file_count
                );
            }
        }
        let mut last = last_emit.lock().unwrap();
        if last.elapsed().as_secs() >= 10 {
            *last = std::time::Instant::now();
            println!(
                "  .. total={} downloaded={} file={:?}",
                p.total, p.downloaded, p.current_file
            );
        }
    });

    let started = std::time::Instant::now();
    let result = service
        .install_or_update(&channel, &install_path, progress, 16, 16, true)
        .await;
    let elapsed = started.elapsed();

    match result {
        Ok(version) => {
            println!();
            println!("== SUCCESS in {elapsed:?}: version {version}");
            let total = max_total.load(Ordering::Relaxed);
            println!(
                "== largest reported download total: {total} B ({:.2} GiB)",
                total as f64 / 1024.0 / 1024.0 / 1024.0
            );
            println!("== stages: {:?}", stages.lock().unwrap());
            Ok(())
        }
        Err(error) => {
            println!();
            println!("== FAILED after {elapsed:?}: {error}");
            println!(
                "== largest reported download total: {} B",
                max_total.load(Ordering::Relaxed)
            );
            Err(error)
        }
    }
}
