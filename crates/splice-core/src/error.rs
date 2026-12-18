use thiserror::Error;

#[derive(Debug, Error)]
pub enum SpliceError {
    #[error("track not found: {0}")]
    TrackNotFound(String),

    #[error("clip not found: {0}")]
    ClipNotFound(String),

    #[error("asset not found: {0}")]
    AssetNotFound(String),

    #[error("track is locked: {0}")]
    TrackLocked(String),

    #[error("invalid operation: {0}")]
    InvalidOperation(String),

    #[error("SRT parse error: {0}")]
    SrtParseError(String),

    #[error("media processing error: {0}")]
    MediaError(String),

    #[error("I/O error: {0}")]
    IoError(#[from] std::io::Error),

    #[error("JSON serialization error: {0}")]
    SerdeError(#[from] serde_json::Error),
}

pub type Result<T> = std::result::Result<T, SpliceError>;
