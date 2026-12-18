pub mod engine;
pub mod error;
pub mod media;
pub mod model;
pub mod srt;

pub use engine::{BatchCommand, Command, CommandResult, TimelineEngine, MAX_UNDO_HISTORY};
pub use error::{Result, SpliceError};
pub use media::{
    compute_audio_levels, detect_silence, extract_waveform_peaks, generate_proxy, probe_media,
    resolve_binary,
};
pub use model::{
    AudioLevelBucket, AudioSettings, Clip, ColorAdjust, MediaAsset, MediaType, Project,
    ProjectSettings, SilenceSegment, TextOverlay, Track, TrackType, Transform,
    PROJECT_SCHEMA_VERSION,
};
pub use srt::{
    export_project_srt, export_srt, extract_srt_cues, format_srt_timestamp, parse_srt,
    parse_srt_timestamp, SrtCue,
};
