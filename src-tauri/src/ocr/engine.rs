use super::config::{self, INPUT_HEIGHT, INPUT_WIDTH};
use super::decoder::decode_ctc;
use super::error::OcrError;
use super::model::{self, ModelDownloadProgress, ModelFiles, OcrModelInfo};
use super::preprocess::{
    preprocess_line, LineBounds, PreprocessOptions, ScreenshotImage, ScreenshotLine,
};
use ort::session::builder::GraphOptimizationLevel;
use ort::{ep, session::Session, value::Tensor};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use tokio::sync::OnceCell;

const MODEL_PROGRESS_EVENT: &str = "ocr-model-download-progress";

/// UID 的合法长度范围。
///
/// 终末地 UID 是 9 位，但历史账号/测试服有 8 位，OCR 偶尔会把首尾字符吞掉，
/// 因此放宽到 7–10 位；再短的纯数字（`22 mm` 里的 `22`、时间戳片段）一律不算。
const UID_MIN_DIGITS: usize = 7;
const UID_MAX_DIGITS: usize = 10;
/// 昵称最多保留多少个字符。
///
/// 真实昵称（`Sciencekill`、`Sciencekill#1309`、`长耳兽之旅`）都在 4–16 个字，
/// 再长的基本都是 HUD 上的任务/物品描述，不该被当成用户名。
const NICKNAME_MAX_CHARS: usize = 16;
/// 「离 UID 最近」的候选范围：超过这个距离的文本块直接不参与比较。
///
/// 页脚里昵称与 UID 是上下紧挨着的两行，中心点距离通常不到一行的行高；而
/// 全图回退时同一个 HUD 上还散落着一堆无关文本。不做距离约束，就变成
/// 「全图随便挑一行像名字的」。
const NICKNAME_MAX_DISTANCE_RATIO: f32 = 0.35;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrStatus {
    pub state: String,
    pub asset: Option<String>,
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub error: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenshotOcrRecognition {
    pub uid: Option<String>,
    pub nickname: Option<String>,
    pub confidence: f32,
    /// 命中来源：`footer`（左下角页脚）或 `full`（整图回退）。
    pub source: String,
}

/// 一条识别出来的文本行：文字 + 在原图里的位置 + 该行置信度。
struct RecognizedLine {
    text: String,
    confidence: f32,
    bounds: LineBounds,
}

pub struct OcrService {
    engine: OnceCell<Arc<OcrEngine>>,
    status: Arc<Mutex<OcrStatus>>,
    intra_op_threads: usize,
    session_count: usize,
}

struct OcrEngine {
    _environment: ort::environment::Environment,
    /// 会话池。`Session::run` 要求 `&mut self`（ORT 内部状态非线程安全），
    /// 所以并行只能靠**多个 session**，不能共享一个加锁串行跑。
    sessions: Vec<Mutex<Session>>,
    /// 轮转游标，把连续请求摊到不同 session 上。
    next_session: AtomicUsize,
    dictionary: Vec<String>,
}

impl OcrService {
    pub fn new(configured_threads: Option<usize>) -> Self {
        Self {
            engine: OnceCell::new(),
            status: Arc::new(Mutex::new(OcrStatus {
                state: "notInitialized".to_string(),
                asset: None,
                downloaded_bytes: 0,
                total_bytes: None,
                error: None,
            })),
            intra_op_threads: config::intra_op_threads(configured_threads),
            session_count: config::session_count(configured_threads),
        }
    }

    pub fn status(&self) -> Result<OcrStatus, OcrError> {
        self.status
            .lock()
            .map(|status| status.clone())
            .map_err(|error| OcrError::Synchronization(error.to_string()))
    }

    pub async fn model_info(&self) -> Result<OcrModelInfo, OcrError> {
        model::model_info().await
    }

    pub async fn initialize(&self, app: tauri::AppHandle) -> Result<(), OcrError> {
        let status = Arc::clone(&self.status);
        let app_handle = app.clone();
        let intra_op_threads = self.intra_op_threads;
        let session_count = self.session_count;

        let result = self
            .engine
            .get_or_try_init(|| async move {
                update_status(&status, "downloading", None, 0, None, None)?;
                let progress_status = Arc::clone(&status);
                let on_progress = |progress: ModelDownloadProgress| {
                    if let Err(error) = update_status(
                        &progress_status,
                        "downloading",
                        Some(progress.asset.clone()),
                        progress.downloaded_bytes,
                        progress.total_bytes,
                        None,
                    ) {
                        crate::log_error!("[ocr] Failed to update model progress: {error}");
                    }
                    if let Err(error) =
                        tauri::Emitter::emit(&app_handle, MODEL_PROGRESS_EVENT, &progress)
                    {
                        crate::log_warn!(
                            "[ocr] Could not publish model download progress: {error}"
                        );
                    }
                };
                let files = model::ensure_models(&on_progress).await?;
                update_status(&status, "initializing", None, 0, None, None)?;
                let engine = tauri::async_runtime::spawn_blocking(move || {
                    OcrEngine::load(files, intra_op_threads, session_count)
                })
                .await
                .map_err(|error| OcrError::Join(error.to_string()))??;
                update_status(&status, "ready", None, 0, None, None)?;
                Ok::<Arc<OcrEngine>, OcrError>(Arc::new(engine))
            })
            .await;

        match result {
            Ok(_) => Ok(()),
            Err(error) => {
                if let Err(status_error) = update_status(
                    &self.status,
                    "failed",
                    None,
                    0,
                    None,
                    Some(error.to_string()),
                ) {
                    crate::log_error!(
                        "[ocr] Failed to record initialization error: {status_error}"
                    );
                }
                Err(error)
            }
        }
    }

    pub async fn recognize(
        &self,
        app: tauri::AppHandle,
        image_path: PathBuf,
    ) -> Result<ScreenshotOcrRecognition, OcrError> {
        self.initialize(app).await?;
        let engine = self.engine.get().cloned().ok_or_else(|| {
            OcrError::Synchronization(
                "OCR session initialization completed without a session".to_string(),
            )
        })?;
        tauri::async_runtime::spawn_blocking(move || engine.recognize_file(&image_path))
            .await
            .map_err(|error| OcrError::Join(error.to_string()))?
    }

    /// 批量识别多张截图（会话池并行）。
    ///
    /// 图库索引一次要处理几十张图，逐张串行是主要的等待来源。这里把整批
    /// 交给 engine 的会话池并行处理；单张失败不影响其余图片。
    pub async fn recognize_many(
        &self,
        app: tauri::AppHandle,
        image_paths: Vec<PathBuf>,
    ) -> Result<Vec<(String, Result<ScreenshotOcrRecognition, OcrError>)>, OcrError> {
        self.initialize(app).await?;
        let engine = self.engine.get().cloned().ok_or_else(|| {
            OcrError::Synchronization(
                "OCR session initialization completed without a session".to_string(),
            )
        })?;
        let keys = image_paths
            .iter()
            .map(|path| {
                path.file_name()
                    .map(|name| name.to_string_lossy().into_owned())
                    .unwrap_or_default()
            })
            .collect::<Vec<_>>();

        let results = tauri::async_runtime::spawn_blocking(move || {
            engine.recognize_batch(&image_paths)
        })
        .await
        .map_err(|error| OcrError::Join(error.to_string()))?;

        Ok(keys.into_iter().zip(results).collect())
    }
}

impl OcrEngine {
    fn load(
        files: ModelFiles,
        intra_op_threads: usize,
        session_count: usize,
    ) -> Result<Self, OcrError> {
        let environment = ort::init()
            .with_name("EndProtocol OCR")
            .with_telemetry(false)
            .build()
            .map_err(|error| OcrError::Runtime(error.to_string()))?;

        // 多 session 共享同一份预打包权重：第一个 session 完成图优化后，其余
        // session 直接复用算子权重，省掉重复的 prepack 与磁盘读取。
        let prepacked = ort::session::builder::PrepackedWeights::new();
        let mut sessions = Vec::with_capacity(session_count.max(1));
        for index in 0..session_count.max(1) {
            let mut builder = Session::builder(&environment)
                .map_err(|error| OcrError::Runtime(error.to_string()))?;
            builder = builder
                .with_optimization_level(GraphOptimizationLevel::Level3)
                .map_err(|error| OcrError::Runtime(error.to_string()))?
                .with_execution_providers([ep::CPU::default().build()])
                .map_err(|error| OcrError::Runtime(error.to_string()))?
                .with_parallel_execution(false)
                .map_err(|error| OcrError::Runtime(error.to_string()))?
                // 每个 session 只用 1 个 intra-op 线程：并行度由 session 数量提供，
                // 而不是让 8 个 session 各开 4 线程互相抢核（16 逻辑核会被 32 线程
                // 过度订阅，实测更慢）。
                .with_intra_threads(intra_op_threads)
                .map_err(|error| OcrError::Runtime(error.to_string()))?
                .with_inter_threads(1)
                .map_err(|error| OcrError::Runtime(error.to_string()))?;
            if index > 0 {
                builder = builder
                    .with_prepacked_weights(&prepacked)
                    .map_err(|error| OcrError::Runtime(error.to_string()))?;
            }
            let session = builder
                .commit_from_file(&files.model_path)
                .map_err(|error| OcrError::Runtime(error.to_string()))?;
            sessions.push(Mutex::new(session));
        }

        Ok(Self {
            _environment: environment,
            sessions,
            next_session: AtomicUsize::new(0),
            dictionary: files.dictionary,
        })
    }

    /// 从池里取一个 session（轮转）。
    fn take_session(&self) -> &Mutex<Session> {
        let index = self.next_session.fetch_add(1, Ordering::Relaxed) % self.sessions.len();
        &self.sessions[index]
    }

    fn recognize_file(&self, path: &Path) -> Result<ScreenshotOcrRecognition, OcrError> {
        self.recognize_file_with(path, &PreprocessOptions::default())
    }

    /// 带显式预处理参数的识别（供精度实验/回归测试使用）。
    fn recognize_file_with(
        &self,
        path: &Path,
        options: &PreprocessOptions,
    ) -> Result<ScreenshotOcrRecognition, OcrError> {
        let screenshot = ScreenshotImage::open(path)?;
        let (width, height) = screenshot.dimensions();

        // 第一步：只认左下角页脚。绝大多数分享图在这一步就命中，成本是
        // 一两次推理，而不是把整张 4K 图切成十几行逐行跑。
        let footer_lines = self.recognize_lines(screenshot.footer_lines(), options)?;
        let footer = parse_recognized_lines(&footer_lines, width, height);
        if footer.uid.is_some() {
            crate::log_debug!(
                "[ocr] Footer OCR matched uid={:?} nickname={:?}",
                footer.uid,
                footer.nickname
            );
            return Ok(ScreenshotOcrRecognition {
                source: "footer".to_string(),
                ..footer
            });
        }

        // 第二步：页脚没有 UID（排版差异、页脚被裁掉、旧版分享卡）时回退整图。
        crate::log_debug!("[ocr] Footer OCR found no uid; falling back to full-image OCR");
        let full_lines = self.recognize_lines(screenshot.full_lines(), options)?;
        let mut recognized = parse_recognized_lines(&full_lines, width, height);
        recognized.source = "full".to_string();
        Ok(recognized)
    }

    /// 批量识别多张截图：文件之间**并行**，文件内部的行再交给 pool 并行。
    ///
    /// 为什么并行要落在「文件」这一层：一次 `Session::run` 已经是 ORT 内部
    /// 多线程（并行度 = intra_op_threads），单张图的行再并行收益很小；而
    /// 一批几十张图是天然可并行的，且每张图都能独立落到一个 session 上。
    pub fn recognize_batch(&self, paths: &[PathBuf]) -> Vec<Result<ScreenshotOcrRecognition, OcrError>> {
        if paths.len() <= 1 || self.sessions.len() <= 1 {
            return paths.iter().map(|path| self.recognize_file(path)).collect();
        }

        let next = AtomicUsize::new(0);
        let results: Vec<Mutex<Option<Result<ScreenshotOcrRecognition, OcrError>>>> =
            (0..paths.len()).map(|_| Mutex::new(None)).collect();

        std::thread::scope(|scope| {
            let workers = self.sessions.len().min(paths.len());
            for _ in 0..workers {
                scope.spawn(|| loop {
                    let index = next.fetch_add(1, Ordering::Relaxed);
                    if index >= paths.len() {
                        break;
                    }
                    let result = self.recognize_file(&paths[index]);
                    if let Ok(mut slot) = results[index].lock() {
                        *slot = Some(result);
                    }
                });
            }
        });

        results
            .into_iter()
            .map(|slot| {
                slot.into_inner()
                    .unwrap_or(None)
                    .unwrap_or_else(|| Err(OcrError::Synchronization("worker lost its result".to_string())))
            })
            .collect()
    }

    fn recognize_lines(
        &self,
        lines: Vec<ScreenshotLine>,
        options: &PreprocessOptions,
    ) -> Result<Vec<RecognizedLine>, OcrError> {
        let mut recognized = Vec::with_capacity(lines.len());
        for line in lines {
            // 取 session 是按行取的（而不是整张图一把攥住）：同一张图的几行
            // 也能落到不同 session 上，页脚 2 行的场景因此天然并行。
            let session = self.take_session();
            let mut session = session
                .lock()
                .map_err(|error| OcrError::Synchronization(error.to_string()))?;
            let input_values = preprocess_line(&line.image, options)?;
            let input = Tensor::from_array((
                [1_usize, 3, INPUT_HEIGHT as usize, INPUT_WIDTH as usize],
                input_values,
            ))
            .map_err(|error| OcrError::Runtime(error.to_string()))?;
            let outputs = session
                .run(ort::inputs!["x" => input])
                .map_err(|error| OcrError::Runtime(error.to_string()))?;
            let (shape, values) = outputs[0]
                .try_extract_tensor::<f32>()
                .map_err(|error| OcrError::Runtime(error.to_string()))?;
            if shape.len() != 3 || shape[0] != 1 {
                return Err(OcrError::Tensor(format!(
                    "recognition output must have shape [1, time, classes], got {shape:?}"
                )));
            }

            let time_steps =
                usize::try_from(shape[1]).map_err(|error| OcrError::Tensor(error.to_string()))?;
            let classes =
                usize::try_from(shape[2]).map_err(|error| OcrError::Tensor(error.to_string()))?;
            let decoded = decode_ctc(values, time_steps, classes, &self.dictionary)?;
            let text = normalize_recognized_text(&decoded.text);
            if text.is_empty() {
                continue;
            }
            recognized.push(RecognizedLine {
                text,
                confidence: decoded.confidence,
                bounds: line.bounds,
            });
        }
        Ok(recognized)
    }
}

fn update_status(
    status: &Mutex<OcrStatus>,
    state: &str,
    asset: Option<String>,
    downloaded_bytes: u64,
    total_bytes: Option<u64>,
    error: Option<String>,
) -> Result<(), OcrError> {
    let mut status = status
        .lock()
        .map_err(|lock_error| OcrError::Synchronization(lock_error.to_string()))?;
    status.state = state.to_string();
    status.asset = asset;
    status.downloaded_bytes = downloaded_bytes;
    status.total_bytes = total_bytes;
    status.error = error;
    Ok(())
}

/// 归一化 OCR 原文：全角数字转半角、去掉首尾空白。
fn normalize_recognized_text(text: &str) -> String {
    normalize_full_width_digits(text).trim().to_string()
}

fn parse_recognized_lines(
    lines: &[RecognizedLine],
    width: u32,
    height: u32,
) -> ScreenshotOcrRecognition {
    let matched = find_uid(lines);
    let (uid, nickname) = match matched {
        Some((uid_line, digits)) => {
            let nickname = find_nickname(lines, uid_line, &digits, width, height);
            (Some(digits), nickname)
        }
        // 连 UID 都认不出来的图（宣传卡片、表情包）不猜昵称：没有 UID 做锚点，
        // 画面里任何一段文字都可能是标题，猜出来的名字只会污染筛选列表。
        None => (None, None),
    };

    let confidences = lines
        .iter()
        .filter(|line| !line.text.is_empty())
        .map(|line| line.confidence)
        .collect::<Vec<_>>();
    let confidence = if confidences.is_empty() {
        0.0
    } else {
        confidences.iter().sum::<f32>() / confidences.len() as f32
    };

    ScreenshotOcrRecognition {
        uid,
        nickname,
        confidence,
        source: "footer".to_string(),
    }
}

/// 在一批文本行里找出 UID，返回命中的行与其中那串数字。
///
/// 判定顺序：
/// 1. 整行就是 7–10 位数字（页脚的标准形态）——最可信；
/// 2. 行内含有这样一串数字（`Sciencekill | UID: 1113780450`）。
///
/// 同一档里取置信度最高的一行。
fn find_uid(lines: &[RecognizedLine]) -> Option<(&RecognizedLine, String)> {
    let mut best: Option<(&RecognizedLine, String, bool, f32)> = None;
    for line in lines {
        let Some(digits) = uid_candidates(&line.text).into_iter().next() else {
            continue;
        };
        let whole_line = digits.len() == line.text.trim().len();
        let score = line.confidence + if whole_line { 0.5 } else { 0.0 };
        let better = match &best {
            None => true,
            Some((_, _, best_whole, best_score)) => {
                (whole_line, score) > (*best_whole, *best_score)
            }
        };
        if better {
            best = Some((line, digits, whole_line, score));
        }
    }
    best.map(|(line, digits, _, _)| (line, digits))
}

/// 从一行文本里抽出所有长度合法的纯数字串（已归一化全角）。
///
/// 同一行里可能同时出现短数字（`f/32`、`22`）和 UID，按**长度降序**返回，
/// 让调用方优先取最像 UID 的那一串，而不是碰巧排在前面的。
///
/// `1113780450` 里如果被 OCR 混进了空格（`1113 780450`），两段都不足 7 位，
/// 这里会先去掉数字之间的空白再判断一次。
fn uid_candidates(text: &str) -> Vec<String> {
    let mut candidates = Vec::new();
    collect_digit_runs(text, &mut candidates);

    // 退一步：去掉空白后再试一次（`1113 780450` → `1113780450`）。
    if text.contains(' ') {
        let compact = text.split_whitespace().collect::<String>();
        let mut compact_candidates = Vec::new();
        collect_digit_runs(&compact, &mut compact_candidates);
        for candidate in compact_candidates {
            if !candidates.contains(&candidate) {
                candidates.push(candidate);
            }
        }
    }

    // 长的优先：9 位 UID 胜过同一行里的 `32`、`22`。
    candidates.sort_by_key(|candidate| std::cmp::Reverse(candidate.len()));
    candidates
}

fn collect_digit_runs(text: &str, out: &mut Vec<String>) {
    let mut current = String::new();
    for character in text.chars().chain(std::iter::once(' ')) {
        if character.is_ascii_digit() {
            current.push(character);
        } else {
            if (UID_MIN_DIGITS..=UID_MAX_DIGITS).contains(&current.len())
                && !out.contains(&current)
            {
                out.push(current.clone());
            }
            current.clear();
        }
    }
}

/// 找出「离 UID 最近、且最像昵称」的那一行。
///
/// 这是需求的核心。两条候选来源：
/// 1. **同一行**：`Sciencekill | UID: 1113780450` 这种横向版式，昵称就在
///    UID 左边 —— 直接按文本切出 `|` 之前的片段；
/// 2. **邻近行**：页脚里昵称与 UID 上下紧挨着，按中心距由近到远挑。
///
/// 页脚之外散落的文本（HUD 任务名、`f/32`、`22 mm`）要么太远，要么不像昵称，
/// 都会被淘汰。同距离时优先取更短的（昵称通常比 HUD 短句短）。
fn find_nickname(
    lines: &[RecognizedLine],
    uid_line: &RecognizedLine,
    uid: &str,
    width: u32,
    height: u32,
) -> Option<String> {
    // 同一行里 UID 之前的部分（`Sciencekill | UID: 1113780450` → `Sciencekill`）。
    if let Some(inline) = inline_nickname(&uid_line.text, uid) {
        return Some(inline);
    }

    let max_distance = width.max(height) as f32 * NICKNAME_MAX_DISTANCE_RATIO;
    let mut candidates = lines
        .iter()
        .filter(|line| !std::ptr::eq(*line, uid_line))
        .filter_map(|line| {
            let text = nickname_candidate(&line.text)?;
            if line.text.contains(uid) {
                return None;
            }
            let distance = uid_line.bounds.distance_to(&line.bounds);
            if distance > max_distance {
                return None;
            }
            Some((distance, text.chars().count(), -line.confidence, text))
        })
        .collect::<Vec<_>>();

    candidates.sort_by(|left, right| {
        left.0
            .partial_cmp(&right.0)
            .unwrap_or(std::cmp::Ordering::Equal)
            // 距离接近时先看「像不像昵称」：短的行优先，避免选中旁边更长的 HUD 短语。
            .then(left.1.cmp(&right.1))
            .then(
                left.2
                    .partial_cmp(&right.2)
                    .unwrap_or(std::cmp::Ordering::Equal),
            )
    });
    candidates.into_iter().next().map(|(_, _, _, text)| text)
}

/// 从「UID 所在那一行」里切出昵称部分。
///
/// 只在 **UID 落在行尾附近** 时才切：那时 UID 左边紧挨着的就是昵称，右侧
/// 只剩分隔符/`UID` 字样。若 UID 出现在行首（标准两行版式的下半行），
/// 左边是空白，这里返回 `None`，交给邻近行逻辑处理。
fn inline_nickname(text: &str, uid: &str) -> Option<String> {
    let position = text.find(uid)?;
    let suffix = text[position + uid.len()..].trim();
    let trailing_is_noise = suffix.is_empty()
        || suffix.chars().all(|character| {
            character.is_whitespace()
                || character.is_ascii_punctuation()
                || "，。·：；、（）【】「」《》".contains(character)
        });
    if !trailing_is_noise {
        return None;
    }

    let prefix = text[..position].trim();
    let prefix = prefix
        .trim_end_matches(|character: char| {
            character.is_whitespace()
                || character.is_ascii_punctuation()
                || "，。·：；、（）【】「」《》".contains(character)
        })
        .trim_end();
    // `UID: 1113780450` 这种前缀本身不是昵称，切完要是只剩 `uid` 字样就放弃。
    let without_label = prefix
        .trim_end_matches(|character: char| {
            character.is_ascii_punctuation() || character.is_whitespace()
        })
        .trim_end();
    let label_stripped = strip_uid_label(without_label);
    nickname_candidate(label_stripped)
}

/// 去掉 `UID` / `ID` / `编号` 这类前缀标签。
fn strip_uid_label(text: &str) -> &str {
    let trimmed = text.trim();
    for label in ["UID", "Uid", "uid", "ID", "Id", "id", "编号", "UID号"] {
        if let Some(rest) = trimmed.strip_suffix(label) {
            let rest = rest.trim();
            if !rest.is_empty() {
                return strip_uid_label(rest);
            }
            return "";
        }
    }
    trimmed
}

/// 判断一行文本是否「像昵称」，是的话返回清洗后的结果。
///
/// 昵称会包含中英文、数字和 `#`（`Sciencekill#1309`），所以要宽松；但必须
/// 排除纯数字（那是 UID）、纯符号（分隔线、光标）、以及带空格的长句
/// （HUD 里的 `储液罐` / `额外获得` 是中文，`f/32` 这种短参数则靠长度淘汰）。
fn nickname_candidate(text: &str) -> Option<String> {
    let cleaned = text
        .trim_matches(|character: char| {
            character.is_whitespace()
                || character.is_ascii_punctuation()
                || "，。·：；、（）【】「」《》".contains(character)
        })
        .trim()
        .to_string();

    if cleaned.is_empty() {
        return None;
    }
    let character_count = cleaned.chars().count();
    if character_count > NICKNAME_MAX_CHARS {
        return None;
    }
    // 页脚昵称是单独一行；带空格的说明是 HUD 里的短语（`额外获得` 之类不会，
    // 但英文 HUD 文本会），不作为用户名。
    if cleaned.split_whitespace().count() > 1 {
        return None;
    }
    // 必须至少含一个字母或中日韩字符：纯数字是 UID，纯符号是装饰。
    if !cleaned
        .chars()
        .any(|character| character.is_alphabetic() || is_cjk(character))
    {
        return None;
    }
    Some(cleaned)
}

fn is_cjk(character: char) -> bool {
    matches!(character as u32,
        0x3400..=0x4DBF | 0x4E00..=0x9FFF | 0xF900..=0xFAFF | 0x3040..=0x30FF | 0xAC00..=0xD7AF)
}

fn normalize_full_width_digits(text: &str) -> String {
    text.chars()
        .map(|character| {
            if ('０'..='９').contains(&character) {
                let digit = u32::from(character) - u32::from('０') + u32::from('0');
                char::from_u32(digit).unwrap_or(character)
            } else {
                character
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::{
        find_uid, normalize_full_width_digits, parse_recognized_lines, LineBounds, OcrEngine,
        RecognizedLine,
    };
    use crate::ocr::config;
    use crate::ocr::model;
    use std::path::PathBuf;
    use std::time::{Duration, Instant};

    fn line(text: &str, bounds: (u32, u32, u32, u32), confidence: f32) -> RecognizedLine {
        RecognizedLine {
            text: text.to_string(),
            confidence,
            bounds: LineBounds {
                x0: bounds.0,
                y0: bounds.1,
                x1: bounds.2,
                y1: bounds.3,
            },
        }
    }

    #[test]
    fn uid_parser_normalizes_full_width_digits_and_selects_longest_candidate() {
        let normalized = normalize_full_width_digits("玩家 １２３４５６７８９０ / 123456");
        assert_eq!(
            super::uid_candidates(&normalized),
            vec!["1234567890".to_string()]
        );
    }

    #[test]
    fn uid_parser_rejoins_digits_split_by_a_space() {
        assert_eq!(
            super::uid_candidates("1113 780450"),
            vec!["1113780450".to_string()]
        );
    }

    #[test]
    fn parses_footer_nickname_above_uid() {
        // 真实页脚版式：昵称在上、UID 紧贴在下。
        let decoded = [
            line("Sciencekill", (44, 1094, 148, 1111), 0.99),
            line("1113780450", (44, 1113, 160, 1128), 0.98),
        ];
        let recognized = parse_recognized_lines(&decoded, 1920, 1159);
        assert_eq!(recognized.nickname.as_deref(), Some("Sciencekill"));
        assert_eq!(recognized.uid.as_deref(), Some("1113780450"));
        assert!(recognized.confidence > 0.9);
    }

    #[test]
    fn nickname_is_the_closest_line_not_the_first_with_letters() {
        // 画面顶部还有一行带字母的 HUD 文本，且它**排在数组前面**。
        // 解析必须按「离 UID 的距离」选，而不是按出现顺序挑第一个。
        let decoded = [
            line("KEEP IMPROVING", (300, 800, 520, 830), 0.99),
            line("Sciencekill", (44, 1094, 148, 1111), 0.95),
            line("1113780450", (44, 1113, 160, 1128), 0.98),
        ];
        let recognized = parse_recognized_lines(&decoded, 1920, 1159);
        assert_eq!(recognized.nickname.as_deref(), Some("Sciencekill"));
    }

    #[test]
    fn couplet_expression_like_hud_text_is_rejected_by_distance() {
        // `f/32` 与 `22 mm` 是页脚右侧的光圈参数：短、含字母、位置也不算远，
        // 但距离仍大于紧贴 UID 的昵称，因此不会盖过真正的昵称。
        let decoded = [
            line("Sciencekill", (44, 1094, 148, 1111), 0.97),
            line("1113780450", (44, 1113, 160, 1128), 0.98),
            line("f/32", (1500, 1105, 1560, 1120), 0.9),
            line("22 mm", (1590, 1105, 1660, 1120), 0.9),
        ];
        let recognized = parse_recognized_lines(&decoded, 1920, 1183);
        assert_eq!(recognized.nickname.as_deref(), Some("Sciencekill"));
    }

    #[test]
    fn uid_prefers_the_whole_line_digits_over_a_short_run() {
        let decoded = [
            line("f/32", (1500, 1105, 1560, 1120), 0.999),
            line("1113780450", (44, 1113, 160, 1128), 0.9),
        ];
        let (_, digits) = find_uid(&decoded).expect("uid must be found");
        assert_eq!(digits, "1113780450");
    }

    #[test]
    fn single_line_footer_splits_nickname_from_uid() {
        // 另一种真实版式：昵称与 UID 排在同一行（`Sciencekill | UID: 1113780450`）。
        let decoded = [line(
            "Sciencekill | UID: 1113780450",
            (1200, 1080, 1660, 1102),
            0.96,
        )];
        let recognized = parse_recognized_lines(&decoded, 1716, 1104);
        assert_eq!(recognized.uid.as_deref(), Some("1113780450"));
        assert_eq!(recognized.nickname.as_deref(), Some("Sciencekill"));
    }

    #[test]
    fn uid_only_line_does_not_yield_the_uid_label_as_nickname() {
        // 行内只有 `UID: 1113780450`，左边没有昵称：不能把 `UID` 当成名字。
        let decoded = [line("UID: 1113780450", (1200, 1080, 1400, 1102), 0.96)];
        let recognized = parse_recognized_lines(&decoded, 1716, 1104);
        assert_eq!(recognized.uid.as_deref(), Some("1113780450"));
        assert_eq!(recognized.nickname, None);
    }

    #[test]
    fn promotional_card_without_uid_does_not_invent_a_nickname() {
        // 宣传卡片没有 UID：绝不能把标题（`长耳兽之旅`）当成用户名写进筛选列表。
        let decoded = [
            line("长耳兽之旅", (60, 780, 260, 900), 0.97),
            line("协议奇点", (700, 560, 1000, 620), 0.98),
        ];
        let recognized = parse_recognized_lines(&decoded, 2116, 1139);
        assert_eq!(recognized.uid, None);
        assert_eq!(recognized.nickname, None);
    }

    #[test]
    fn hash_suffixed_nickname_keeps_its_discriminator() {
        let decoded = [
            line("Sciencekill#1309", (44, 1094, 180, 1111), 0.96),
            line("45235032", (44, 1113, 150, 1128), 0.97),
        ];
        let recognized = parse_recognized_lines(&decoded, 1920, 1159);
        assert_eq!(recognized.uid.as_deref(), Some("45235032"));
        assert_eq!(recognized.nickname.as_deref(), Some("Sciencekill#1309"));
    }

    #[test]
    fn long_hud_sentence_is_not_a_nickname() {
        let decoded = [
            line("这是一个非常长的游戏内提示文本不应该被当成昵称", (44, 1094, 700, 1111), 0.98),
            line("1113780450", (44, 1113, 160, 1128), 0.98),
        ];
        let recognized = parse_recognized_lines(&decoded, 1920, 1159);
        assert_eq!(recognized.uid.as_deref(), Some("1113780450"));
        assert_eq!(recognized.nickname, None);
    }

    #[test]
    fn short_cjk_nickname_is_accepted() {
        let decoded = [
            line("长耳兽之旅", (44, 1094, 148, 1111), 0.96),
            line("1113780450", (44, 1113, 160, 1128), 0.98),
        ];
        let recognized = parse_recognized_lines(&decoded, 1920, 1159);
        assert_eq!(recognized.nickname.as_deref(), Some("长耳兽之旅"));
    }

    #[test]
    #[ignore = "requires ENDPROTOCOL_OCR_TEST_MODEL, ENDPROTOCOL_OCR_TEST_DICTIONARY, and ENDPROTOCOL_OCR_TEST_DIR"]
    fn benchmark_parallel_batch() {
        // 量化并行收益：同一批截图，串行 vs 会话池并行。
        let model_path = PathBuf::from(
            std::env::var("ENDPROTOCOL_OCR_TEST_MODEL").expect("model env"),
        );
        let dictionary_path = PathBuf::from(
            std::env::var("ENDPROTOCOL_OCR_TEST_DICTIONARY").expect("dict env"),
        );
        let directory = PathBuf::from(
            std::env::var("ENDPROTOCOL_OCR_TEST_DIR").expect("dir env"),
        );

        let mut paths = std::fs::read_dir(&directory)
            .expect("read dir")
            .filter_map(Result::ok)
            .map(|entry| entry.path())
            .filter(|path| {
                path.extension()
                    .and_then(|extension| extension.to_str())
                    .is_some_and(|extension| {
                        matches!(
                            extension.to_ascii_lowercase().as_str(),
                            "png" | "jpg" | "jpeg" | "bmp" | "webp"
                        )
                    })
            })
            .collect::<Vec<_>>();
        paths.sort();

        let session_count = config::session_count(None);
        println!("session_count={session_count} paths={}", paths.len());

        let files = model::load_local_files(model_path.clone(), dictionary_path.clone())
            .expect("verify model");
        let engine = OcrEngine::load(files, 1, session_count).expect("load engine");

        let serial_started = Instant::now();
        for path in &paths {
            let _ = engine.recognize_file(path).expect("serial recognize");
        }
        let serial = serial_started.elapsed();

        // 预热一次，避免把首次 ORT 初始化算进并行成绩。
        let _ = engine.recognize_file(&paths[0]).expect("warm up");

        let parallel_started = Instant::now();
        let results = engine.recognize_batch(&paths);
        let parallel = parallel_started.elapsed();

        let ok = results.iter().filter(|result| result.is_ok()).count();
        println!(
            "serial={}ms parallel={}ms speedup={:.2}x ok={ok}/{}",
            serial.as_millis(),
            parallel.as_millis(),
            serial.as_secs_f64() / parallel.as_secs_f64(),
            paths.len()
        );
    }

    #[test]
    #[ignore = "requires ENDPROTOCOL_OCR_TEST_MODEL, ENDPROTOCOL_OCR_TEST_DICTIONARY, and ENDPROTOCOL_OCR_TEST_DIR"]
    fn benchmark_preprocess_variants() {
        // 不换模型的前提下，逐项量化预处理参数的精度差异。
        use crate::ocr::preprocess::PreprocessOptions;

        let model_path = PathBuf::from(
            std::env::var("ENDPROTOCOL_OCR_TEST_MODEL").expect("model env"),
        );
        let dictionary_path = PathBuf::from(
            std::env::var("ENDPROTOCOL_OCR_TEST_DICTIONARY").expect("dict env"),
        );
        let directory = PathBuf::from(
            std::env::var("ENDPROTOCOL_OCR_TEST_DIR").expect("dir env"),
        );

        let mut paths = std::fs::read_dir(&directory)
            .expect("read dir")
            .filter_map(Result::ok)
            .map(|entry| entry.path())
            .filter(|path| {
                path.extension()
                    .and_then(|extension| extension.to_str())
                    .is_some_and(|extension| {
                        matches!(
                            extension.to_ascii_lowercase().as_str(),
                            "png" | "jpg" | "jpeg" | "bmp" | "webp"
                        )
                    })
            })
            .collect::<Vec<_>>();
        paths.sort();

        // 对比度扫描：这是唯一实测有收益的旋钮（放大/留白是几何空操作，
        // 多一次重采样反而更糊）。保留这个基准，方便以后换模型时重新标定。
        let variants = [
            ("contrast off", PreprocessOptions { contrast: 1.0 }),
            ("contrast 1.2", PreprocessOptions { contrast: 1.2 }),
            ("contrast 1.3", PreprocessOptions { contrast: 1.3 }),
            ("contrast 1.4 (default)", PreprocessOptions { contrast: 1.4 }),
            ("contrast 1.6", PreprocessOptions { contrast: 1.6 }),
            ("contrast 2.0", PreprocessOptions { contrast: 2.0 }),
        ];

        // ort::init() 整进程只允许一次，所以 engine 只建一次，参数逐次传入。
        let files = model::load_local_files(model_path, dictionary_path).expect("verify model");
        let engine = OcrEngine::load(files, 1, 1).expect("load engine");

        for (label, options) in variants {
            let started = Instant::now();
            let mut ok_uid = 0;
            let mut ok_name = 0;
            let mut correct_uid = 0;
            let mut exact_name = 0;
            let mut wrong = Vec::new();
            for path in &paths {
                let result = engine
                    .recognize_file_with(&path.to_path_buf(), &options)
                    .expect("recognize");
                if result.uid.is_some() {
                    ok_uid += 1;
                }
                if result.uid.as_deref() == Some("1113780450") {
                    correct_uid += 1;
                }
                if result.nickname.as_deref() == Some("Sciencekill") {
                    ok_name += 1;
                }
                if result.uid.as_deref() == Some("1113780450")
                    && result.nickname.as_deref() == Some("Sciencekill")
                {
                    exact_name += 1;
                } else if result.uid.is_some() || result.nickname.is_some() {
                    wrong.push(format!(
                        "{}=uid:{:?}/name:{:?}",
                        path.file_stem().unwrap().to_string_lossy(),
                        result.uid,
                        result.nickname
                    ));
                }
            }
            println!(
                "{label:<24} uid_any={ok_uid:<3} uid_exact={correct_uid:<3} name={ok_name:<3} both_exact={exact_name:<3} {:>5}ms wrong: {}",
                started.elapsed().as_millis(),
                wrong.join(" | ")
            );
        }
    }

    #[test]
    #[ignore = "requires ENDPROTOCOL_OCR_TEST_MODEL, ENDPROTOCOL_OCR_TEST_DICTIONARY, and ENDPROTOCOL_OCR_TEST_DIR"]
    fn benchmark_screenshot_directory() {
        // 回归用：把一整目录的真实截图跑一遍，逐张打印识别结果与耗时。
        // 页脚版式一旦漂移（游戏改排版 / 分辨率变化），这里会立刻看到 uid 变空。
        let model_path = PathBuf::from(
            std::env::var("ENDPROTOCOL_OCR_TEST_MODEL")
                .expect("set ENDPROTOCOL_OCR_TEST_MODEL to the exported ONNX model"),
        );
        let dictionary_path = PathBuf::from(
            std::env::var("ENDPROTOCOL_OCR_TEST_DICTIONARY")
                .expect("set ENDPROTOCOL_OCR_TEST_DICTIONARY to the official dictionary"),
        );
        let directory = PathBuf::from(
            std::env::var("ENDPROTOCOL_OCR_TEST_DIR")
                .expect("set ENDPROTOCOL_OCR_TEST_DIR to a folder of screenshots"),
        );

        let files = model::load_local_files(model_path, dictionary_path)
            .expect("verify local OCR model and dictionary");
        let engine = OcrEngine::load(files, 1, config::session_count(None))
            .expect("load local OCR session");

        let mut entries = std::fs::read_dir(&directory)
            .expect("read screenshot directory")
            .filter_map(Result::ok)
            .map(|entry| entry.path())
            .filter(|path| {
                path.extension()
                    .and_then(|extension| extension.to_str())
                    .is_some_and(|extension| {
                        matches!(
                            extension.to_ascii_lowercase().as_str(),
                            "png" | "jpg" | "jpeg" | "bmp" | "webp"
                        )
                    })
            })
            .collect::<Vec<_>>();
        entries.sort();

        let mut matched = 0;
        for path in &entries {
            let started = Instant::now();
            let recognition = engine.recognize_file(path).expect("recognize screenshot");
            let elapsed = started.elapsed();
            if recognition.uid.is_some() {
                matched += 1;
            }
            println!(
                "{:>6}ms uid={:?} nickname={:?} source={} file={}",
                elapsed.as_millis(),
                recognition.uid,
                recognition.nickname,
                recognition.source,
                path.file_name()
                    .map(|name| name.to_string_lossy().into_owned())
                    .unwrap_or_default()
            );
        }
        println!("{matched}/{} screenshots produced a uid", entries.len());
    }

    #[test]
    #[ignore = "requires ENDPROTOCOL_OCR_TEST_MODEL, ENDPROTOCOL_OCR_TEST_DICTIONARY, and ENDPROTOCOL_OCR_TEST_IMAGE"]
    fn benchmark_local_model() {
        let model_path = PathBuf::from(
            std::env::var("ENDPROTOCOL_OCR_TEST_MODEL")
                .expect("set ENDPROTOCOL_OCR_TEST_MODEL to the exported ONNX model"),
        );
        let dictionary_path = PathBuf::from(
            std::env::var("ENDPROTOCOL_OCR_TEST_DICTIONARY")
                .expect("set ENDPROTOCOL_OCR_TEST_DICTIONARY to the official dictionary"),
        );
        let image_path = PathBuf::from(
            std::env::var("ENDPROTOCOL_OCR_TEST_IMAGE")
                .expect("set ENDPROTOCOL_OCR_TEST_IMAGE to a screenshot"),
        );
        let file_loading = Instant::now();
        let files = model::load_local_files(model_path, dictionary_path)
            .expect("verify local OCR model and dictionary");
        let artifact_validation = file_loading.elapsed();

        let session_loading = Instant::now();
        let engine = OcrEngine::load(files, config::intra_op_threads(None), 1)
            .expect("load local OCR session");
        let session_load_time = session_loading.elapsed();

        let cold_inference = Instant::now();
        let first = engine
            .recognize_file(&image_path)
            .expect("recognize benchmark image");
        let cold_time = cold_inference.elapsed();
        let mut samples = Vec::with_capacity(30);
        for _ in 0..5 {
            engine
                .recognize_file(&image_path)
                .expect("warm up OCR session");
        }
        for _ in 0..30 {
            let started = Instant::now();
            engine
                .recognize_file(&image_path)
                .expect("run OCR benchmark inference");
            samples.push(started.elapsed());
        }
        samples.sort_unstable();
        let average = samples.iter().copied().sum::<Duration>() / samples.len() as u32;
        let p50 = samples[(samples.len() - 1) * 50 / 100];
        let p95 = samples[(samples.len() - 1) * 95 / 100];
        println!("artifact_validation_ms={}", artifact_validation.as_millis());
        println!("session_load_ms={}", session_load_time.as_millis());
        println!("first_inference_ms={}", cold_time.as_millis());
        println!("warm_average_ms={}", average.as_millis());
        println!("warm_p50_ms={}", p50.as_millis());
        println!("warm_p95_ms={}", p95.as_millis());
        println!("recognition={first:?}");
    }
}
