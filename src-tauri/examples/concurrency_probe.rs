//! 并发 Range 探测：找出高并发下流解码失败的真实底层错误。
use futures_util::StreamExt;

#[tokio::main]
async fn main() -> Result<(), String> {
    let url = std::env::args().nth(1).ok_or("need url")?;
    let concurrency: usize = std::env::args()
        .nth(2)
        .and_then(|v| v.parse().ok())
        .unwrap_or(8);
    let total: u64 = 950_591_724;

    let client = endprotocol_lib::utils::http_client::create_client();
    let per = total / concurrency as u64;

    let mut tasks = Vec::new();
    for i in 0..concurrency {
        let client = client.clone();
        let url = url.clone();
        let start = i as u64 * per;
        let end = if i + 1 == concurrency {
            total - 1
        } else {
            start + per - 1
        };
        tasks.push(tokio::spawn(async move {
            let resp = client
                .get(&url)
                .header("Range", format!("bytes={start}-{end}"))
                .send()
                .await
                .map_err(|e| format!("slice {i} send: {e}"))?;
            if resp.status() != reqwest::StatusCode::PARTIAL_CONTENT {
                return Err(format!("slice {i} status {}", resp.status()));
            }
            let mut stream = resp.bytes_stream();
            let mut got = 0u64;
            while let Some(chunk) = stream.next().await {
                match chunk {
                    Ok(bytes) => got += bytes.len() as u64,
                    Err(e) => {
                        // 打印完整错误链
                        let mut text = format!("slice {i} stream after {got}: {e}");
                        let mut src: Option<&(dyn std::error::Error + 'static)> =
                            std::error::Error::source(&e);
                        while let Some(inner) = src {
                            text.push_str(&format!("\n    caused by: {inner}"));
                            src = std::error::Error::source(inner);
                        }
                        return Err(text);
                    }
                }
            }
            Ok(got)
        }));
    }

    let mut failures = 0;
    for (i, task) in tasks.into_iter().enumerate() {
        match task.await {
            Ok(Ok(got)) => println!("slice {i}: {got} bytes"),
            Ok(Err(e)) => {
                println!("slice {i} FAILED: {e}");
                failures += 1;
            }
            Err(e) => println!("slice {i} join: {e}"),
        }
    }
    println!("failures={failures}");
    Ok(())
}
