use super::config::{
    self, DICTIONARY_FILENAME, DICTIONARY_OBJECT_PATH, DICTIONARY_SHA256, DICTIONARY_SOURCE,
    MODEL_FILENAME, MODEL_OBJECT_PATH, MODEL_SHA256, MODEL_SOURCE, MODEL_VERSION,
    ONNX_OPSET_VERSION, ONNX_RUNTIME_VERSION, OUTPUT_CLASSES,
};
use super::error::OcrError;
use crate::utils::{http_client, paths};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::io;
use std::path::{Path, PathBuf};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use uuid::Uuid;

const DOWNLOAD_ATTEMPTS: usize = 3;
const MAX_MODEL_BYTES: u64 = 64 * 1024 * 1024;
const MAX_DICTIONARY_BYTES: u64 = 2 * 1024 * 1024;

pub struct ModelFiles {
    pub model_path: PathBuf,
    pub dictionary: Vec<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelDownloadProgress {
    pub asset: String,
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrModelInfo {
    pub model_version: &'static str,
    pub model_source: &'static str,
    pub model_object_path: &'static str,
    pub model_sha256: &'static str,
    pub model_size_bytes: Option<u64>,
    pub dictionary_source: &'static str,
    pub dictionary_object_path: &'static str,
    pub dictionary_sha256: &'static str,
    pub dictionary_size_bytes: Option<u64>,
    pub dictionary_entries: usize,
    pub output_classes: usize,
    pub onnx_opset_version: u32,
    pub onnx_runtime_version: &'static str,
}

pub async fn ensure_models(
    on_progress: &(dyn Fn(ModelDownloadProgress) + Send + Sync),
) -> Result<ModelFiles, OcrError> {
    let directory = paths::ocr_models_dir().map_err(|error| {
        OcrError::Configuration(format!("failed to resolve OCR model cache: {error}"))
    })?;
    tokio::fs::create_dir_all(&directory).await?;

    let model_path = directory.join(MODEL_FILENAME);
    ensure_artifact(
        &model_path,
        &config::model_url()?,
        MODEL_SHA256,
        "model",
        MAX_MODEL_BYTES,
        on_progress,
    )
    .await?;

    let dictionary_path = directory.join(DICTIONARY_FILENAME);
    ensure_artifact(
        &dictionary_path,
        &config::dictionary_url()?,
        DICTIONARY_SHA256,
        "dictionary",
        MAX_DICTIONARY_BYTES,
        on_progress,
    )
    .await?;

    let dictionary = load_dictionary(&dictionary_path)?;
    Ok(ModelFiles {
        model_path,
        dictionary,
    })
}

pub fn load_local_files(
    model_path: PathBuf,
    dictionary_path: PathBuf,
) -> Result<ModelFiles, OcrError> {
    verify_file_hash(&model_path, MODEL_SHA256)?;
    verify_file_hash(&dictionary_path, DICTIONARY_SHA256)?;
    Ok(ModelFiles {
        model_path,
        dictionary: load_dictionary(&dictionary_path)?,
    })
}

pub async fn model_info() -> Result<OcrModelInfo, OcrError> {
    let directory = paths::ocr_models_dir().map_err(|error| {
        OcrError::Configuration(format!("failed to resolve OCR model cache: {error}"))
    })?;
    let model_size_bytes = optional_file_size(&directory.join(MODEL_FILENAME)).await?;
    let dictionary_size_bytes = optional_file_size(&directory.join(DICTIONARY_FILENAME)).await?;

    Ok(OcrModelInfo {
        model_version: MODEL_VERSION,
        model_source: MODEL_SOURCE,
        model_object_path: MODEL_OBJECT_PATH,
        model_sha256: MODEL_SHA256,
        model_size_bytes,
        dictionary_source: DICTIONARY_SOURCE,
        dictionary_object_path: DICTIONARY_OBJECT_PATH,
        dictionary_sha256: DICTIONARY_SHA256,
        dictionary_size_bytes,
        dictionary_entries: OUTPUT_CLASSES - 1,
        output_classes: OUTPUT_CLASSES,
        onnx_opset_version: ONNX_OPSET_VERSION,
        onnx_runtime_version: ONNX_RUNTIME_VERSION,
    })
}

fn load_dictionary(path: &Path) -> Result<Vec<String>, OcrError> {
    let content = std::fs::read_to_string(path)?;
    let mut dictionary = Vec::new();
    for (line_number, line) in content.lines().enumerate() {
        if line.is_empty() {
            return Err(OcrError::Integrity(format!(
                "character dictionary contains an empty entry at {}",
                line_number + 1
            )));
        }
        if line.chars().any(char::is_control) {
            return Err(OcrError::Integrity(format!(
                "character dictionary entry {} contains a control character",
                line_number + 1
            )));
        }
        dictionary.push(line.to_string());
    }

    if dictionary.len() + 2 != OUTPUT_CLASSES {
        return Err(OcrError::Integrity(format!(
            "character dictionary contains {} entries; the model requires {}",
            dictionary.len(),
            OUTPUT_CLASSES - 2
        )));
    }

    dictionary.push(" ".to_string());
    Ok(dictionary)
}

async fn ensure_artifact(
    destination: &Path,
    url: &str,
    expected_sha256: &str,
    asset: &str,
    max_bytes: u64,
    on_progress: &(dyn Fn(ModelDownloadProgress) + Send + Sync),
) -> Result<(), OcrError> {
    config::validate_sha256(expected_sha256, asset)?;
    if is_valid_cached_file(destination, expected_sha256).await? {
        return Ok(());
    }

    let client = http_client::create_client();
    let mut last_error = None;
    for attempt in 1..=DOWNLOAD_ATTEMPTS {
        let temporary = destination.with_file_name(format!(
            "{}.{}.part",
            destination
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or("ocr-model"),
            Uuid::new_v4()
        ));
        match download_once(
            &client,
            url,
            &temporary,
            destination,
            expected_sha256,
            asset,
            max_bytes,
            on_progress,
        )
        .await
        {
            Ok(()) => return Ok(()),
            Err(error) => {
                if let Err(cleanup_error) = tokio::fs::remove_file(&temporary).await {
                    if cleanup_error.kind() != io::ErrorKind::NotFound {
                        crate::log_warn!(
                            "[ocr] Failed to remove partial {} download: {}",
                            asset,
                            cleanup_error
                        );
                    }
                }
                crate::log_warn!(
                    "[ocr] {} download attempt {}/{} failed: {}",
                    asset,
                    attempt,
                    DOWNLOAD_ATTEMPTS,
                    error
                );
                last_error = Some(error);
                if attempt < DOWNLOAD_ATTEMPTS {
                    tokio::time::sleep(std::time::Duration::from_millis(250 * attempt as u64))
                        .await;
                }
            }
        }
    }

    Err(last_error
        .unwrap_or_else(|| OcrError::Download(format!("{asset} download failed without an error"))))
}

async fn download_once(
    client: &reqwest::Client,
    url: &str,
    temporary: &Path,
    destination: &Path,
    expected_sha256: &str,
    asset: &str,
    max_bytes: u64,
    on_progress: &(dyn Fn(ModelDownloadProgress) + Send + Sync),
) -> Result<(), OcrError> {
    let response = client.get(url).send().await?.error_for_status()?;
    let total_bytes = response.content_length();
    if total_bytes.is_some_and(|size| size > max_bytes) {
        return Err(OcrError::Download(format!(
            "{asset} exceeds the {max_bytes}-byte size limit"
        )));
    }

    let mut file = tokio::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(temporary)
        .await?;
    let mut response = response;
    let mut downloaded_bytes = 0_u64;
    let mut hasher = Sha256::new();
    while let Some(chunk) = response.chunk().await? {
        downloaded_bytes = downloaded_bytes
            .checked_add(chunk.len() as u64)
            .ok_or_else(|| OcrError::Download(format!("{asset} size overflow")))?;
        if downloaded_bytes > max_bytes {
            return Err(OcrError::Download(format!(
                "{asset} exceeds the {max_bytes}-byte size limit"
            )));
        }
        hasher.update(&chunk);
        file.write_all(&chunk).await?;
        on_progress(ModelDownloadProgress {
            asset: asset.to_string(),
            downloaded_bytes,
            total_bytes,
        });
    }
    file.flush().await?;
    file.sync_all().await?;
    drop(file);

    let actual_sha256 = hex::encode(hasher.finalize());
    if !actual_sha256.eq_ignore_ascii_case(expected_sha256) {
        return Err(OcrError::Integrity(format!(
            "{asset} SHA-256 mismatch (expected {expected_sha256}, got {actual_sha256})"
        )));
    }
    atomic_replace(temporary, destination)?;
    Ok(())
}

async fn is_valid_cached_file(path: &Path, expected_sha256: &str) -> Result<bool, OcrError> {
    match tokio::fs::metadata(path).await {
        Ok(metadata) if metadata.is_file() => {
            let actual_sha256 = hash_file(path).await?;
            if actual_sha256.eq_ignore_ascii_case(expected_sha256) {
                Ok(true)
            } else {
                crate::log_warn!(
                    "[ocr] Cached artifact {} failed SHA-256 verification",
                    path.display()
                );
                Ok(false)
            }
        }
        Ok(_) => Err(OcrError::Integrity(format!(
            "cached OCR artifact is not a regular file: {}",
            path.display()
        ))),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(OcrError::Io(error)),
    }
}

async fn hash_file(path: &Path) -> Result<String, OcrError> {
    let mut file = tokio::fs::File::open(path).await?;
    let mut buffer = vec![0_u8; 64 * 1024];
    let mut hasher = Sha256::new();
    loop {
        let read = file.read(&mut buffer).await?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(hex::encode(hasher.finalize()))
}

fn verify_file_hash(path: &Path, expected_sha256: &str) -> Result<(), OcrError> {
    let bytes = std::fs::read(path)?;
    let actual_sha256 = hex::encode(Sha256::digest(&bytes));
    if !actual_sha256.eq_ignore_ascii_case(expected_sha256) {
        return Err(OcrError::Integrity(format!(
            "local model artifact SHA-256 mismatch: expected {expected_sha256}, got {actual_sha256}"
        )));
    }
    Ok(())
}

async fn optional_file_size(path: &Path) -> Result<Option<u64>, OcrError> {
    match tokio::fs::metadata(path).await {
        Ok(metadata) if metadata.is_file() => Ok(Some(metadata.len())),
        Ok(_) => Err(OcrError::Integrity(format!(
            "cached OCR artifact is not a regular file: {}",
            path.display()
        ))),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(OcrError::Io(error)),
    }
}

#[cfg(windows)]
fn atomic_replace(source: &Path, destination: &Path) -> Result<(), OcrError> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
    };

    let source = source
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect::<Vec<_>>();
    let destination = destination
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect::<Vec<_>>();
    let result = unsafe {
        MoveFileExW(
            source.as_ptr(),
            destination.as_ptr(),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    };
    if result == 0 {
        return Err(OcrError::Io(io::Error::last_os_error()));
    }
    Ok(())
}

#[cfg(not(windows))]
fn atomic_replace(source: &Path, destination: &Path) -> Result<(), OcrError> {
    std::fs::rename(source, destination)?;
    Ok(())
}
