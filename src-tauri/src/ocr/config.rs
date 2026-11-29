use crate::ocr::error::OcrError;

pub const MODEL_VERSION: &str = "PP-OCRv5_mobile_rec / PaddleOCR 3.0.0";
pub const MODEL_FILENAME: &str = "ppocrv5_mobile_rec_v1.onnx";
pub const DICTIONARY_FILENAME: &str = "ppocrv5_dict_v1.txt";

pub const R2_PUBLIC_BASE_URL: &str = "https://updates.msk-network.cn";
pub const MODEL_OBJECT_PATH: &str = "models/ocr/ppocrv5_mobile_rec/v1/model.onnx";
pub const MODEL_SHA256: &str = "c08a4ed3e44362f4bb9d8ac8f8aa2da5d9c40931898d5bd8bd6d763f327526ec";
pub const DICTIONARY_OBJECT_PATH: &str = "models/ocr/ppocrv5_mobile_rec/v1/ppocrv5_dict.txt";
pub const DICTIONARY_SHA256: &str =
    "d1979e9f794c464c0d2e0b70a7fe14dd978e9dc644c0e71f14158cdf8342af1b";

pub const DICTIONARY_SOURCE: &str =
    "https://github.com/PaddlePaddle/PaddleOCR/blob/a8474288ad53c0f439c272b786c5fa6240f0cf27/ppocr/utils/dict/ppocrv5_dict.txt";
pub const MODEL_SOURCE: &str = "https://paddle-model-ecology.bj.bcebos.com/paddlex/official_inference_model/paddle3.0.0/PP-OCRv5_mobile_rec_infer.tar";

pub const INPUT_HEIGHT: u32 = 48;
pub const INPUT_WIDTH: u32 = 320;
pub const OUTPUT_CLASSES: usize = 18_385;
pub const DEFAULT_MAX_INTRA_OP_THREADS: usize = 4;
pub const MAX_CONFIGURED_INTRA_OP_THREADS: usize = 16;
/// 会话池上限。
///
/// 每个 session 都会吃一份算子 prepack 内存与少量固定开销，8 个已经是
/// 「16 逻辑核里留足余量、又不至于把内存撑爆」的折中。再多也不会更快：
/// 单次推理的算力需求很小，瓶颈在同步与内存带宽。
pub const MAX_OCR_SESSIONS: usize = 8;
pub const ONNX_OPSET_VERSION: u32 = 14;
/// `ort` 2.0.0-rc.15 静态链接的 ONNX Runtime 版本（pyke 预编译包 `ms@1.31.0`）。
///
/// 该常量必须与 `src-tauri/Cargo.toml` 里 `ort` 的版本保持同步：ORT ≥ 1.23 的静态库
/// 需要 glibc ≥ 2.38、ORT ≥ 1.28 还需要 libstdc++ ≥ 13，这直接决定 Linux 构建机必须是
/// `ubuntu-24.04`。换 `ort` 版本时一并更新此处。
pub const ONNX_RUNTIME_VERSION: &str = "1.31.0";

pub fn intra_op_threads(configured: Option<usize>) -> usize {
    match configured {
        Some(1..=MAX_CONFIGURED_INTRA_OP_THREADS) => configured.unwrap_or(1),
        Some(value) => {
            crate::log_warn!(
                "[ocr] Ignoring invalid ocr_intra_op_threads value {}; expected 1..={}",
                value,
                MAX_CONFIGURED_INTRA_OP_THREADS
            );
            default_intra_op_threads()
        }
        None => default_intra_op_threads(),
    }
}

/// 会话池大小。
///
/// 多 session 并行的意义：`Session::run` 要求 `&mut self`，单个 session
/// 上的推理必须串行。批处理时只有多开 session 才能让多个文件同时跑。
///
/// `intra_op_threads` × `session_count` 刻意不超过可用并行度：让 8 个 session
/// 各开 4 线程会过度订阅 16 核，反而比「8 session × 1 线程」慢。
pub fn session_count(configured_threads: Option<usize>) -> usize {
    let parallelism = std::thread::available_parallelism()
        .map(|count| count.get())
        .unwrap_or(4);
    // 每个 session 至少分到 1 个逻辑核；页脚 2 行的场景 2 个就够了，
    // 但批处理时给到上限更划算。
    let by_parallelism = (parallelism / intra_op_threads(configured_threads).max(1)).max(2);
    by_parallelism.clamp(1, MAX_OCR_SESSIONS)
}

fn default_intra_op_threads() -> usize {
    std::thread::available_parallelism()
        .map(|count| count.get().min(DEFAULT_MAX_INTRA_OP_THREADS).max(1))
        .unwrap_or(1)
}

pub fn model_url() -> Result<String, OcrError> {
    asset_url(MODEL_OBJECT_PATH)
}

pub fn dictionary_url() -> Result<String, OcrError> {
    asset_url(DICTIONARY_OBJECT_PATH)
}

fn asset_url(object_path: &str) -> Result<String, OcrError> {
    if !R2_PUBLIC_BASE_URL.starts_with("https://") {
        return Err(OcrError::Configuration(
            "OCR R2 public base URL must use HTTPS".to_string(),
        ));
    }

    Ok(format!(
        "{}/{}",
        R2_PUBLIC_BASE_URL.trim_end_matches('/'),
        object_path
    ))
}

pub fn validate_sha256(value: &str, artifact: &str) -> Result<(), OcrError> {
    if value.len() != 64 || !value.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(OcrError::Configuration(format!(
            "OCR {artifact} SHA-256 is not configured"
        )));
    }
    Ok(())
}
