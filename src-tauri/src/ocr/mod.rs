mod config;
mod decoder;
mod engine;
mod error;
mod model;
mod preprocess;

pub use engine::OcrStatus;
pub use engine::{OcrService, ScreenshotOcrRecognition};
pub use model::OcrModelInfo;
