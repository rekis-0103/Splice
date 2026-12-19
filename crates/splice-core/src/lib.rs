pub mod engine;
pub mod error;
pub mod export;
pub mod keyframes;
pub mod media;
pub mod model;
pub mod srt;

pub use engine::{BatchCommand, Command, CommandResult, TimelineEngine, MAX_UNDO_HISTORY};
pub use error::{Result, SpliceError};
pub use export::{build_ffmpeg_export_args, ExportCodec, ExportPreset, ExportSettings};
pub use keyframes::{
    apply_easing, evaluate_clip_color, evaluate_clip_transform, evaluate_clip_volume,
    evaluate_keyframe,
};
pub use media::{
    compute_audio_levels, detect_silence, extract_waveform_peaks, generate_proxy, probe_media,
    resolve_binary,
};
pub use model::{
    AudioLevelBucket, AudioSettings, Clip, ColorAdjust, EasingType, Keyframe, KeyframeProperty,
    MediaAsset, MediaType, Project, ProjectSettings, SilenceSegment, TextOverlay, Track, TrackType,
    Transform, Transition, TransitionType, PROJECT_SCHEMA_VERSION,
};
pub use srt::{
    export_project_srt, export_srt, extract_srt_cues, format_srt_timestamp, parse_srt,
    parse_srt_timestamp, SrtCue,
};
