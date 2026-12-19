use serde::{Deserialize, Serialize};
use uuid::Uuid;

pub const PROJECT_SCHEMA_VERSION: &str = "1.0.0";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub version: String,
    pub name: String,
    pub settings: ProjectSettings,
    pub assets: Vec<MediaAsset>,
    pub tracks: Vec<Track>,
    pub playhead_ms: u64,
}

impl Project {
    pub fn new(name: impl Into<String>) -> Self {
        Self {
            version: PROJECT_SCHEMA_VERSION.to_string(),
            name: name.into(),
            settings: ProjectSettings::default(),
            assets: Vec::new(),
            tracks: vec![
                Track::new(TrackType::Video, "Video 1"),
                Track::new(TrackType::Audio, "Audio 1"),
                Track::new(TrackType::Text, "Text 1"),
            ],
            playhead_ms: 0,
        }
    }

    pub fn total_duration_ms(&self) -> u64 {
        self.tracks
            .iter()
            .flat_map(|t| t.clips.iter())
            .map(|c| c.timeline_end_ms())
            .max()
            .unwrap_or(0)
    }
}

impl Default for Project {
    fn default() -> Self {
        Self::new("Untitled Project")
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSettings {
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub sample_rate: u32,
}

impl Default for ProjectSettings {
    fn default() -> Self {
        Self {
            width: 1920,
            height: 1080,
            fps: 30.0,
            sample_rate: 48_000,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MediaType {
    Video,
    Audio,
    Image,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaAsset {
    pub id: String,
    pub name: String,
    pub path: String,
    #[serde(default)]
    pub proxy_path: Option<String>,
    pub media_type: MediaType,
    pub duration_ms: u64,
    #[serde(default)]
    pub width: Option<u32>,
    #[serde(default)]
    pub height: Option<u32>,
    #[serde(default)]
    pub fps: Option<f64>,
    #[serde(default)]
    pub has_audio: bool,
    #[serde(default)]
    pub waveform_peaks: Vec<f32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TrackType {
    Video,
    Audio,
    Text,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub id: String,
    pub track_type: TrackType,
    pub name: String,
    #[serde(default)]
    pub muted: bool,
    #[serde(default)]
    pub locked: bool,
    #[serde(default)]
    pub clips: Vec<Clip>,
}

impl Track {
    pub fn new(track_type: TrackType, name: impl Into<String>) -> Self {
        Self {
            id: Uuid::new_v4().to_string(),
            track_type,
            name: name.into(),
            muted: false,
            locked: false,
            clips: Vec::new(),
        }
    }

    pub fn sort_clips(&mut self) {
        self.clips.sort_by_key(|c| c.timeline_start_ms);
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TransitionType {
    Crossfade,
    Dissolve,
    WipeLeft,
    WipeRight,
    SlideLeft,
    SlideRight,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Transition {
    pub id: String,
    pub transition_type: TransitionType,
    pub duration_ms: u64,
}

impl Transition {
    pub fn new(transition_type: TransitionType, duration_ms: u64) -> Self {
        Self {
            id: Uuid::new_v4().to_string(),
            transition_type,
            duration_ms,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EasingType {
    #[default]
    Linear,
    EaseIn,
    EaseOut,
    EaseInOut,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum KeyframeProperty {
    X,
    Y,
    ScaleX,
    ScaleY,
    Rotation,
    Opacity,
    Brightness,
    Contrast,
    Saturation,
    Volume,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Keyframe {
    pub time_ms: u64,
    pub property: KeyframeProperty,
    pub value: f32,
    #[serde(default)]
    pub easing: EasingType,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Clip {
    pub id: String,
    #[serde(default)]
    pub asset_id: Option<String>,
    pub name: String,
    pub timeline_start_ms: u64,
    pub source_in_ms: u64,
    pub source_out_ms: u64,
    #[serde(default = "default_speed")]
    pub speed: f64,
    #[serde(default)]
    pub audio: AudioSettings,
    #[serde(default)]
    pub text: Option<TextOverlay>,
    #[serde(default)]
    pub transform: Transform,
    #[serde(default)]
    pub color: ColorAdjust,
    #[serde(default)]
    pub transition_in: Option<Transition>,
    #[serde(default)]
    pub transition_out: Option<Transition>,
    #[serde(default)]
    pub keyframes: Vec<Keyframe>,
}

fn default_speed() -> f64 {
    1.0
}

impl Clip {
    pub fn new_media(
        asset_id: impl Into<String>,
        name: impl Into<String>,
        timeline_start_ms: u64,
        duration_ms: u64,
    ) -> Self {
        Self {
            id: Uuid::new_v4().to_string(),
            asset_id: Some(asset_id.into()),
            name: name.into(),
            timeline_start_ms,
            source_in_ms: 0,
            source_out_ms: duration_ms,
            speed: 1.0,
            audio: AudioSettings::default(),
            text: None,
            transform: Transform::default(),
            color: ColorAdjust::default(),
            transition_in: None,
            transition_out: None,
            keyframes: Vec::new(),
        }
    }

    pub fn new_text(
        name: impl Into<String>,
        timeline_start_ms: u64,
        duration_ms: u64,
        text: TextOverlay,
    ) -> Self {
        Self {
            id: Uuid::new_v4().to_string(),
            asset_id: None,
            name: name.into(),
            timeline_start_ms,
            source_in_ms: 0,
            source_out_ms: duration_ms,
            speed: 1.0,
            audio: AudioSettings::default(),
            text: Some(text),
            transform: Transform::default(),
            color: ColorAdjust::default(),
            transition_in: None,
            transition_out: None,
            keyframes: Vec::new(),
        }
    }

    pub fn source_duration_ms(&self) -> u64 {
        self.source_out_ms.saturating_sub(self.source_in_ms)
    }

    pub fn timeline_duration_ms(&self) -> u64 {
        let speed = if self.speed.is_finite() && self.speed > 0.0 {
            self.speed
        } else {
            1.0
        };
        ((self.source_duration_ms() as f64) / speed).round() as u64
    }

    pub fn timeline_end_ms(&self) -> u64 {
        self.timeline_start_ms
            .saturating_add(self.timeline_duration_ms())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioSettings {
    pub volume: f32,
    pub muted: bool,
    pub fade_in_ms: u64,
    pub fade_out_ms: u64,
}

impl Default for AudioSettings {
    fn default() -> Self {
        Self {
            volume: 1.0,
            muted: false,
            fade_in_ms: 0,
            fade_out_ms: 0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextOverlay {
    pub content: String,
    pub font_family: String,
    pub font_size: f32,
    pub color: String,
    #[serde(default)]
    pub bg_color: Option<String>,
    pub x: f32,
    pub y: f32,
    pub align: String,
}

impl Default for TextOverlay {
    fn default() -> Self {
        Self {
            content: String::new(),
            font_family: "Inter, sans-serif".to_string(),
            font_size: 48.0,
            color: "#ffffff".to_string(),
            bg_color: Some("rgba(0, 0, 0, 0.6)".to_string()),
            x: 0.5,
            y: 0.85,
            align: "center".to_string(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Transform {
    pub x: f32,
    pub y: f32,
    pub scale_x: f32,
    pub scale_y: f32,
    pub rotation: f32,
    pub opacity: f32,
}

impl Default for Transform {
    fn default() -> Self {
        Self {
            x: 0.0,
            y: 0.0,
            scale_x: 1.0,
            scale_y: 1.0,
            rotation: 0.0,
            opacity: 1.0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ColorAdjust {
    pub brightness: f32,
    pub contrast: f32,
    pub saturation: f32,
}

impl Default for ColorAdjust {
    fn default() -> Self {
        Self {
            brightness: 0.0,
            contrast: 1.0,
            saturation: 1.0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SilenceSegment {
    pub start_ms: u64,
    pub end_ms: u64,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioLevelBucket {
    pub start_ms: u64,
    pub end_ms: u64,
    pub rms_db: f32,
    pub peak_db: f32,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn project_serializes_with_camel_case_schema() {
        let mut project = Project::new("Schema Check");
        project.playhead_ms = 1250;
        project.assets.push(MediaAsset {
            id: "a1".into(),
            name: "clip.mp4".into(),
            path: "/tmp/clip.mp4".into(),
            proxy_path: None,
            media_type: MediaType::Video,
            duration_ms: 4000,
            width: Some(1920),
            height: Some(1080),
            fps: Some(30.0),
            has_audio: true,
            waveform_peaks: vec![0.1, 0.9],
        });
        project.tracks[0]
            .clips
            .push(Clip::new_media("a1", "Clip 1", 0, 4000));

        let val = serde_json::to_value(&project).unwrap();
        assert_eq!(val["playheadMs"], 1250);
        assert_eq!(val["settings"]["sampleRate"], 48_000);
        assert_eq!(val["assets"][0]["mediaType"], "video");
        assert_eq!(val["assets"][0]["hasAudio"], true);
        assert_eq!(val["assets"][0]["waveformPeaks"][1], serde_json::json!(0.9_f32));
        assert_eq!(val["tracks"][0]["trackType"], "video");
        assert_eq!(val["tracks"][0]["clips"][0]["timelineStartMs"], 0);
        assert_eq!(val["tracks"][0]["clips"][0]["sourceOutMs"], 4000);

        let roundtrip: Project = serde_json::from_value(val).unwrap();
        assert_eq!(roundtrip, project);
    }
}
