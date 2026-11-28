#[cfg(desktop)]
use crate::ocr::{OcrService, ScreenshotOcrRecognition};
#[cfg(desktop)]
use std::sync::Arc;
#[cfg(desktop)]
use tauri::{AppHandle, State};

#[cfg(desktop)]
#[tauri::command]
pub async fn initialize_ocr(
    app: AppHandle,
    service: State<'_, Arc<OcrService>>,
) -> Result<crate::ocr::OcrModelInfo, String> {
    service.initialize(app).await.map_err(|error| {
        crate::log_error!("[ocr] Initialization failed: {error}");
        error.to_string()
    })?;
    service.model_info().await.map_err(|error| {
        crate::log_error!("[ocr] Failed to read model information: {error}");
        error.to_string()
    })
}

#[cfg(desktop)]
#[tauri::command]
pub fn get_ocr_status(
    service: State<'_, Arc<OcrService>>,
) -> Result<crate::ocr::OcrStatus, String> {
    service.status().map_err(|error| {
        crate::log_error!("[ocr] Failed to read status: {error}");
        error.to_string()
    })
}

#[cfg(desktop)]
#[tauri::command]
pub async fn get_ocr_model_info(
    service: State<'_, Arc<OcrService>>,
) -> Result<crate::ocr::OcrModelInfo, String> {
    service.model_info().await.map_err(|error| {
        crate::log_error!("[ocr] Failed to read model information: {error}");
        error.to_string()
    })
}

#[cfg(desktop)]
#[tauri::command]
pub async fn recognize_endfield_screenshot(
    app: AppHandle,
    service: State<'_, Arc<OcrService>>,
    file_name: String,
) -> Result<ScreenshotOcrRecognition, String> {
    let path = crate::commands::image::resolve_endfield_screenshot_path(&file_name)?;
    service.recognize(app, path).await.map_err(|error| {
        crate::log_error!("[ocr] Failed to recognize screenshot '{file_name}': {error}");
        error.to_string()
    })
}

/// 一次识别多张截图，返回**逐张**结果。
///
/// 为什么要批处理而不是前端循环调用单张命令：`Session::run` 要求独占
/// session，单张命令在任一时刻只能用到一个 session，几十张图等于串行。
/// 批量入口让后端把整批摊到会话池上并行（实测 ~2.9x）。
///
/// 单张失败只体现在该条的 `error` 里，不影响其他图片。
#[cfg(desktop)]
#[tauri::command]
pub async fn recognize_endfield_screenshots(
    app: AppHandle,
    service: State<'_, Arc<OcrService>>,
    file_names: Vec<String>,
) -> Result<Vec<BatchOcrItem>, String> {
    if file_names.is_empty() {
        return Ok(Vec::new());
    }

    // 先逐个校验路径：任何越界文件名都不该被送进识别队列。
    let mut paths = Vec::with_capacity(file_names.len());
    for file_name in &file_names {
        paths.push(crate::commands::image::resolve_endfield_screenshot_path(file_name)?);
    }

    let results = service
        .recognize_many(app, paths)
        .await
        .map_err(|error| {
            crate::log_error!("[ocr] Batch recognition failed: {error}");
            error.to_string()
        })?;

    Ok(results
        .into_iter()
        .map(|(name, result)| match result {
            Ok(recognition) => BatchOcrItem {
                file_name: name,
                uid: recognition.uid,
                nickname: recognition.nickname,
                confidence: recognition.confidence,
                source: recognition.source,
                error: None,
            },
            Err(error) => BatchOcrItem {
                file_name: name,
                uid: None,
                nickname: None,
                confidence: 0.0,
                source: "footer".to_string(),
                error: Some(error.to_string()),
            },
        })
        .collect())
}

/// 批量识别中单张截图的识别结果。
#[cfg(desktop)]
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchOcrItem {
    pub file_name: String,
    pub uid: Option<String>,
    pub nickname: Option<String>,
    pub confidence: f32,
    pub source: String,
    /// 仅当这张图识别失败时非空。
    pub error: Option<String>,
}

#[cfg(not(desktop))]
#[tauri::command]
pub async fn initialize_ocr() -> Result<(), String> {
    Err("OCR is only available on desktop platforms".to_string())
}

#[cfg(not(desktop))]
#[tauri::command]
pub fn get_ocr_status() -> Result<serde_json::Value, String> {
    Err("OCR is only available on desktop platforms".to_string())
}

#[cfg(not(desktop))]
#[tauri::command]
pub async fn get_ocr_model_info() -> Result<serde_json::Value, String> {
    Err("OCR is only available on desktop platforms".to_string())
}

#[cfg(not(desktop))]
#[tauri::command]
pub async fn recognize_endfield_screenshot(
    _file_name: String,
) -> Result<serde_json::Value, String> {
    Err("OCR is only available on desktop platforms".to_string())
}

#[cfg(not(desktop))]
#[tauri::command]
pub async fn recognize_endfield_screenshots(
    _file_names: Vec<String>,
) -> Result<serde_json::Value, String> {
    Err("OCR is only available on desktop platforms".to_string())
}
