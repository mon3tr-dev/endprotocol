use std::io;

#[derive(Debug, thiserror::Error)]
pub enum OcrError {
    #[error("OCR configuration error: {0}")]
    Configuration(String),
    #[error("OCR model download failed: {0}")]
    Download(String),
    #[error("OCR model integrity check failed: {0}")]
    Integrity(String),
    #[error("Invalid OCR image: {0}")]
    InvalidImage(String),
    #[error("OCR image decode failed: {0}")]
    Image(#[from] image::ImageError),
    #[error("OCR file operation failed: {0}")]
    Io(#[from] io::Error),
    #[error("ONNX Runtime failed: {0}")]
    Runtime(String),
    #[error("OCR HTTP request failed: {0}")]
    Http(#[from] reqwest::Error),
    #[error("OCR background task failed: {0}")]
    Join(String),
    #[error("OCR tensor shape is invalid: {0}")]
    Tensor(String),
    #[error("OCR synchronization failed: {0}")]
    Synchronization(String),
}
