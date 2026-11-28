//! 最小复现：单个 Range 请求逐块读取，定位 "error decoding response body" 的来源。
use futures_util::StreamExt;

#[tokio::main]
async fn main() -> Result<(), String> {
    let url = std::env::args().nth(1).ok_or("need url")?;
    let client = endprotocol_lib::utils::http_client::create_client();

    let resp = client
        .get(&url)
        .header("Range", "bytes=0-1048575")
        .send()
        .await
        .map_err(|e| format!("send: {e}"))?;
    println!("status={} version={:?}", resp.status(), resp.version());
    for (k, v) in resp.headers() {
        println!("  {}: {:?}", k, v);
    }

    let mut stream = resp.bytes_stream();
    let mut total = 0usize;
    let mut chunks = 0usize;
    while let Some(chunk) = stream.next().await {
        match chunk {
            Ok(bytes) => {
                total += bytes.len();
                chunks += 1;
            }
            Err(e) => {
                println!("STREAM ERROR after {total} bytes / {chunks} chunks: {e}");
                if let Some(src) = std::error::Error::source(&e) {
                    println!("  source: {src}");
                }
                return Err(e.to_string());
            }
        }
    }
    println!("OK read {total} bytes in {chunks} chunks");
    Ok(())
}
