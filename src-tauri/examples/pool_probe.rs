//! 对比：HTTP/2（默认）vs HTTP/1.1 + 大连接池，在 8 并发 Range 下的表现。
use futures_util::StreamExt;
use std::time::Instant;

async fn run(label: &str, client: reqwest::Client, url: &str, concurrency: usize) -> Result<(), String> {
    let total: u64 = 950_591_724;
    let per = total / concurrency as u64;
    let started = Instant::now();
    let mut tasks = Vec::new();
    for i in 0..concurrency {
        let client = client.clone();
        let url = url.to_string();
        let start = i as u64 * per;
        let end = if i + 1 == concurrency { total - 1 } else { start + per - 1 };
        tasks.push(tokio::spawn(async move {
            let resp = client
                .get(&url)
                .header("Range", format!("bytes={start}-{end}"))
                .send()
                .await
                .map_err(|e| format!("slice {i} send: {e}"))?;
            let ver = resp.version();
            if resp.status() != reqwest::StatusCode::PARTIAL_CONTENT {
                return Err(format!("slice {i} status {}", resp.status()));
            }
            let mut stream = resp.bytes_stream();
            let mut got = 0u64;
            while let Some(chunk) = stream.next().await {
                match chunk {
                    Ok(bytes) => got += bytes.len() as u64,
                    Err(e) => return Err(format!("slice {i} stream after {got}: {e}")),
                }
            }
            Ok((got, ver))
        }));
    }

    let mut total_got = 0u64;
    let mut failures = 0;
    let mut versions = std::collections::HashSet::new();
    for task in tasks {
        match task.await {
            Ok(Ok((got, ver))) => {
                total_got += got;
                versions.insert(format!("{ver:?}"));
            }
            Ok(Err(e)) => {
                println!("  {e}");
                failures += 1;
            }
            Err(e) => {
                println!("  join: {e}");
                failures += 1;
            }
        }
    }
    let elapsed = started.elapsed();
    let mbps = total_got as f64 / elapsed.as_secs_f64() / (1024.0 * 1024.0);
    println!(
        "{label}: got={total_got} in {elapsed:.1?} ({mbps:.1} MiB/s) failures={failures} versions={versions:?}"
    );
    Ok(())
}

#[tokio::main]
async fn main() -> Result<(), String> {
    let url = std::env::args().nth(1).ok_or("need url")?;
    let concurrency: usize = std::env::args()
        .nth(2)
        .and_then(|v| v.parse().ok())
        .unwrap_or(8);

    // A: 默认（HTTP/2 多路复用）
    let default_client = reqwest::Client::builder()
        .read_timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| format!("build: {e}"))?;
    let _ = run("h2-default", default_client, &url, concurrency).await;

    // B: 强制 HTTP/1.1 + 大连接池（每主机 64）
    let h1_client = reqwest::Client::builder()
        .http1_only()
        .pool_max_idle_per_host(64)
        .pool_idle_timeout(std::time::Duration::from_secs(90))
        .read_timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| format!("build: {e}"))?;
    let _ = run("h1-pool64", h1_client, &url, concurrency).await;

    Ok(())
}
