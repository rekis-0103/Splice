use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::error::{Result, SpliceError};
use crate::model::{
    AudioSettings, Clip, ColorAdjust, Keyframe, KeyframeProperty, MediaAsset, Project, TextOverlay,
    Track, TrackType, Transform, Transition, TransitionType,
};
use crate::srt::SrtCue;

pub const MAX_UNDO_HISTORY: usize = 200;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchCommand {
    pub commands: Vec<Command>,
}

impl From<BatchCommand> for Command {
    fn from(batch: BatchCommand) -> Self {
        Command::Batch(batch.commands)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
#[allow(clippy::large_enum_variant)]
pub enum Command {
    AddTrack {
        #[serde(default)]
        id: Option<String>,
        track_type: TrackType,
        name: String,
    },
    SetTrackMuted {
        track_id: String,
        muted: bool,
    },
    SetTrackLocked {
        track_id: String,
        locked: bool,
    },
    AddClip {
        track_id: String,
        clip: Clip,
    },
    MoveClip {
        clip_id: String,
        new_start_ms: u64,
        #[serde(default)]
        target_track_id: Option<String>,
    },
    TrimClip {
        clip_id: String,
        #[serde(default)]
        new_timeline_start_ms: Option<u64>,
        #[serde(default)]
        new_source_in_ms: Option<u64>,
        #[serde(default)]
        new_source_out_ms: Option<u64>,
    },
    SplitClip {
        clip_id: String,
        split_at_ms: u64,
        #[serde(default)]
        right_clip_id: Option<String>,
    },
    DeleteClip {
        clip_id: String,
    },
    SetClipSpeed {
        clip_id: String,
        speed: f64,
    },
    AddTextOverlay {
        #[serde(default)]
        track_id: Option<String>,
        #[serde(default)]
        clip_id: Option<String>,
        #[serde(default)]
        name: Option<String>,
        timeline_start_ms: u64,
        duration_ms: u64,
        text: TextOverlay,
    },
    UpdateTextOverlay {
        clip_id: String,
        text: TextOverlay,
    },
    ImportSrtClips {
        #[serde(default)]
        track_id: Option<String>,
        cues: Vec<SrtCue>,
        #[serde(default)]
        style: Option<TextOverlay>,
    },
    SetClipAudio {
        clip_id: String,
        audio: AudioSettings,
    },
    DetachAudio {
        clip_id: String,
        #[serde(default)]
        target_audio_track_id: Option<String>,
        #[serde(default)]
        new_clip_id: Option<String>,
    },
    SetClipTransform {
        clip_id: String,
        transform: Transform,
    },
    SetClipColor {
        clip_id: String,
        color: ColorAdjust,
    },
    AddTransition {
        clip_id: String,
        position: String,
        transition_type: TransitionType,
        duration_ms: u64,
    },
    RemoveTransition {
        clip_id: String,
        position: String,
    },
    SetKeyframe {
        clip_id: String,
        keyframe: Keyframe,
    },
    DeleteKeyframe {
        clip_id: String,
        property: KeyframeProperty,
        time_ms: u64,
    },
    SetPlayhead {
        position_ms: u64,
    },
    AddAsset {
        asset: MediaAsset,
    },
    RenameProject {
        name: String,
    },
    Batch(Vec<Command>),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandResult {
    pub created_ids: Vec<String>,
    pub description: String,
}

#[derive(Debug, Clone)]
pub struct TimelineEngine {
    pub project: Project,
    undo_stack: Vec<Project>,
    redo_stack: Vec<Project>,
}

impl Default for TimelineEngine {
    fn default() -> Self {
        Self::new(Project::default())
    }
}

impl TimelineEngine {
    pub fn new(project: Project) -> Self {
        Self {
            project,
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
        }
    }

    pub fn new_empty(name: impl Into<String>) -> Self {
        Self::new(Project::new(name))
    }

    pub fn project(&self) -> &Project {
        &self.project
    }

    pub fn can_undo(&self) -> bool {
        !self.undo_stack.is_empty()
    }

    pub fn can_redo(&self) -> bool {
        !self.redo_stack.is_empty()
    }

    pub fn undo_len(&self) -> usize {
        self.undo_stack.len()
    }

    pub fn redo_len(&self) -> usize {
        self.redo_stack.len()
    }

    pub fn total_duration_ms(&self) -> u64 {
        self.project.total_duration_ms()
    }

    pub fn find_clip(&self, clip_id: &str) -> Option<(&Track, &Clip)> {
        for track in &self.project.tracks {
            if let Some(clip) = track.clips.iter().find(|c| c.id == clip_id) {
                return Some((track, clip));
            }
        }
        None
    }

    pub fn find_asset(&self, asset_id: &str) -> Option<&MediaAsset> {
        self.project.assets.iter().find(|a| a.id == asset_id)
    }

    /// Snap a candidate timeline position to 0, the playhead, or any other clip edge
    /// within `threshold_ms`. Returns the closest snap point, or `candidate_ms` unchanged.
    pub fn snap_position_ms(
        &self,
        candidate_ms: u64,
        threshold_ms: u64,
        exclude_clip_id: Option<&str>,
    ) -> u64 {
        let mut best_pos = candidate_ms;
        let mut best_dist = threshold_ms.saturating_add(1);

        let mut consider = |target: u64| {
            let dist = candidate_ms.abs_diff(target);
            if dist <= threshold_ms && dist < best_dist {
                best_dist = dist;
                best_pos = target;
            }
        };

        consider(0);
        consider(self.project.playhead_ms);

        for track in &self.project.tracks {
            for clip in &track.clips {
                if exclude_clip_id.is_some_and(|id| id == clip.id) {
                    continue;
                }
                consider(clip.timeline_start_ms);
                consider(clip.timeline_end_ms());
            }
        }

        best_pos
    }

    /// Execute a command. Mutating commands are recorded on the undo stack (max 200).
    /// `Batch` executes atomically: if any inner command fails, the entire batch rolls back.
    pub fn execute(&mut self, cmd: Command) -> Result<CommandResult> {
        if let Command::SetPlayhead { position_ms } = cmd {
            self.project.playhead_ms = position_ms;
            return Ok(CommandResult {
                created_ids: Vec::new(),
                description: format!("Set playhead to {position_ms}ms"),
            });
        }

        let snapshot = self.project.clone();
        match self.apply_command(cmd) {
            Ok(result) => {
                self.push_undo_snapshot(snapshot);
                self.redo_stack.clear();
                Ok(result)
            }
            Err(err) => {
                self.project = snapshot;
                Err(err)
            }
        }
    }

    pub fn execute_batch(&mut self, batch: BatchCommand) -> Result<CommandResult> {
        self.execute(Command::Batch(batch.commands))
    }

    pub fn undo(&mut self) -> Result<bool> {
        let Some(previous) = self.undo_stack.pop() else {
            return Ok(false);
        };
        let current = std::mem::replace(&mut self.project, previous);
        self.redo_stack.push(current);
        if self.redo_stack.len() > MAX_UNDO_HISTORY {
            self.redo_stack.remove(0);
        }
        Ok(true)
    }

    pub fn redo(&mut self) -> Result<bool> {
        let Some(next) = self.redo_stack.pop() else {
            return Ok(false);
        };
        let current = std::mem::replace(&mut self.project, next);
        self.push_undo_snapshot(current);
        Ok(true)
    }

    pub fn save_project(&self, path: &Path) -> Result<()> {
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent)?;
            }
        }
        let json = serde_json::to_string_pretty(&self.project)?;
        fs::write(path, json)?;
        Ok(())
    }

    pub fn load_project(path: &Path) -> Result<Self> {
        let raw = fs::read_to_string(path)?;
        let project: Project = serde_json::from_str(&raw)?;
        Ok(Self::new(project))
    }

    fn push_undo_snapshot(&mut self, snapshot: Project) {
        self.undo_stack.push(snapshot);
        if self.undo_stack.len() > MAX_UNDO_HISTORY {
            let overflow = self.undo_stack.len() - MAX_UNDO_HISTORY;
            self.undo_stack.drain(0..overflow);
        }
    }

    fn find_clip_indices(&self, clip_id: &str) -> Result<(usize, usize)> {
        for (ti, track) in self.project.tracks.iter().enumerate() {
            if let Some(ci) = track.clips.iter().position(|c| c.id == clip_id) {
                return Ok((ti, ci));
            }
        }
        Err(SpliceError::ClipNotFound(clip_id.to_string()))
    }

    fn ensure_track_unlocked(&self, track_idx: usize) -> Result<()> {
        let track = &self.project.tracks[track_idx];
        if track.locked {
            return Err(SpliceError::TrackLocked(track.id.clone()));
        }
        Ok(())
    }

    fn resolve_or_create_track(
        &mut self,
        requested_id: Option<String>,
        track_type: TrackType,
        default_prefix: &str,
    ) -> Result<(usize, Option<String>)> {
        if let Some(id) = requested_id {
            let idx = self
                .project
                .tracks
                .iter()
                .position(|t| t.id == id)
                .ok_or_else(|| SpliceError::TrackNotFound(id.clone()))?;
            self.ensure_track_unlocked(idx)?;
            return Ok((idx, None));
        }

        if let Some(idx) = self
            .project
            .tracks
            .iter()
            .position(|t| t.track_type == track_type && !t.locked)
        {
            return Ok((idx, None));
        }

        let count = self
            .project
            .tracks
            .iter()
            .filter(|t| t.track_type == track_type)
            .count()
            + 1;
        let track = Track::new(track_type, format!("{default_prefix} {count}"));
        let new_id = track.id.clone();
        self.project.tracks.push(track);
        Ok((self.project.tracks.len() - 1, Some(new_id)))
    }

    fn apply_command(&mut self, cmd: Command) -> Result<CommandResult> {
        match cmd {
            Command::AddTrack {
                id,
                track_type,
                name,
            } => {
                let mut track = Track::new(track_type, name.clone());
                if let Some(custom_id) = id {
                    track.id = custom_id;
                }
                let created_id = track.id.clone();
                self.project.tracks.push(track);
                Ok(CommandResult {
                    created_ids: vec![created_id],
                    description: format!("Added track '{name}'"),
                })
            }

            Command::SetTrackMuted { track_id, muted } => {
                let track = self
                    .project
                    .tracks
                    .iter_mut()
                    .find(|t| t.id == track_id)
                    .ok_or_else(|| SpliceError::TrackNotFound(track_id.clone()))?;
                track.muted = muted;
                Ok(CommandResult {
                    created_ids: Vec::new(),
                    description: format!(
                        "{} track '{}'",
                        if muted { "Muted" } else { "Unmuted" },
                        track.name
                    ),
                })
            }

            Command::SetTrackLocked { track_id, locked } => {
                let track = self
                    .project
                    .tracks
                    .iter_mut()
                    .find(|t| t.id == track_id)
                    .ok_or_else(|| SpliceError::TrackNotFound(track_id.clone()))?;
                track.locked = locked;
                Ok(CommandResult {
                    created_ids: Vec::new(),
                    description: format!(
                        "{} track '{}'",
                        if locked { "Locked" } else { "Unlocked" },
                        track.name
                    ),
                })
            }

            Command::AddClip { track_id, mut clip } => {
                let idx = self
                    .project
                    .tracks
                    .iter()
                    .position(|t| t.id == track_id)
                    .ok_or_else(|| SpliceError::TrackNotFound(track_id.clone()))?;
                self.ensure_track_unlocked(idx)?;

                if clip.source_out_ms <= clip.source_in_ms {
                    return Err(SpliceError::InvalidOperation(
                        "clip source_out_ms must be greater than source_in_ms".into(),
                    ));
                }
                if !clip.speed.is_finite() || clip.speed <= 0.0 {
                    return Err(SpliceError::InvalidOperation(
                        "clip speed must be positive".into(),
                    ));
                }
                if clip.id.trim().is_empty() {
                    clip.id = Uuid::new_v4().to_string();
                }

                let created_id = clip.id.clone();
                let clip_name = clip.name.clone();
                self.project.tracks[idx].clips.push(clip);
                self.project.tracks[idx].sort_clips();

                Ok(CommandResult {
                    created_ids: vec![created_id],
                    description: format!("Added clip '{clip_name}'"),
                })
            }

            Command::MoveClip {
                clip_id,
                new_start_ms,
                target_track_id,
            } => {
                let (src_ti, ci) = self.find_clip_indices(&clip_id)?;
                self.ensure_track_unlocked(src_ti)?;

                if let Some(target_id) = target_track_id {
                    let dst_ti = self
                        .project
                        .tracks
                        .iter()
                        .position(|t| t.id == target_id)
                        .ok_or_else(|| SpliceError::TrackNotFound(target_id.clone()))?;
                    self.ensure_track_unlocked(dst_ti)?;

                    let mut clip = self.project.tracks[src_ti].clips.remove(ci);
                    clip.timeline_start_ms = new_start_ms;
                    self.project.tracks[dst_ti].clips.push(clip);
                    self.project.tracks[dst_ti].sort_clips();
                } else {
                    self.project.tracks[src_ti].clips[ci].timeline_start_ms = new_start_ms;
                    self.project.tracks[src_ti].sort_clips();
                }

                Ok(CommandResult {
                    created_ids: Vec::new(),
                    description: format!("Moved clip '{clip_id}' to {new_start_ms}ms"),
                })
            }

            Command::TrimClip {
                clip_id,
                new_timeline_start_ms,
                new_source_in_ms,
                new_source_out_ms,
            } => {
                let (ti, ci) = self.find_clip_indices(&clip_id)?;
                self.ensure_track_unlocked(ti)?;

                let clip = &mut self.project.tracks[ti].clips[ci];
                let candidate_in = new_source_in_ms.unwrap_or(clip.source_in_ms);
                let candidate_out = new_source_out_ms.unwrap_or(clip.source_out_ms);

                if candidate_out <= candidate_in {
                    return Err(SpliceError::InvalidOperation(
                        "trimmed source_out_ms must be greater than source_in_ms".into(),
                    ));
                }

                if let Some(start) = new_timeline_start_ms {
                    clip.timeline_start_ms = start;
                }
                clip.source_in_ms = candidate_in;
                clip.source_out_ms = candidate_out;
                self.project.tracks[ti].sort_clips();

                Ok(CommandResult {
                    created_ids: Vec::new(),
                    description: format!("Trimmed clip '{clip_id}'"),
                })
            }

            Command::SplitClip {
                clip_id,
                split_at_ms,
                right_clip_id,
            } => {
                let (ti, ci) = self.find_clip_indices(&clip_id)?;
                self.ensure_track_unlocked(ti)?;

                let orig = self.project.tracks[ti].clips[ci].clone();
                let start = orig.timeline_start_ms;
                let end = orig.timeline_end_ms();

                if split_at_ms <= start || split_at_ms >= end {
                    return Err(SpliceError::InvalidOperation(format!(
                        "split_at_ms ({split_at_ms}) must be strictly between clip start ({start}) and end ({end})"
                    )));
                }

                let timeline_offset = split_at_ms - start;
                let source_offset = ((timeline_offset as f64) * orig.speed).round() as u64;
                let split_source_ms = (orig.source_in_ms + source_offset)
                    .max(orig.source_in_ms + 1)
                    .min(orig.source_out_ms.saturating_sub(1));

                if split_source_ms <= orig.source_in_ms || split_source_ms >= orig.source_out_ms {
                    return Err(SpliceError::InvalidOperation(
                        "clip is too short to split at the requested position".into(),
                    ));
                }

                let mut left = orig.clone();
                left.source_out_ms = split_source_ms;

                let mut right = orig;
                right.id = right_clip_id.unwrap_or_else(|| Uuid::new_v4().to_string());
                right.timeline_start_ms = split_at_ms;
                right.source_in_ms = split_source_ms;
                let new_id = right.id.clone();

                self.project.tracks[ti].clips[ci] = left;
                self.project.tracks[ti].clips.push(right);
                self.project.tracks[ti].sort_clips();

                Ok(CommandResult {
                    created_ids: vec![new_id],
                    description: format!("Split clip '{clip_id}' at {split_at_ms}ms"),
                })
            }

            Command::DeleteClip { clip_id } => {
                let (ti, ci) = self.find_clip_indices(&clip_id)?;
                self.ensure_track_unlocked(ti)?;
                self.project.tracks[ti].clips.remove(ci);
                Ok(CommandResult {
                    created_ids: Vec::new(),
                    description: format!("Deleted clip '{clip_id}'"),
                })
            }

            Command::SetClipSpeed { clip_id, speed } => {
                if !speed.is_finite() || !(0.1..=16.0).contains(&speed) {
                    return Err(SpliceError::InvalidOperation(format!(
                        "speed must be between 0.1 and 16.0, got {speed}"
                    )));
                }
                let (ti, ci) = self.find_clip_indices(&clip_id)?;
                self.ensure_track_unlocked(ti)?;
                self.project.tracks[ti].clips[ci].speed = speed;
                Ok(CommandResult {
                    created_ids: Vec::new(),
                    description: format!("Set clip '{clip_id}' speed to {speed:.2}x"),
                })
            }

            Command::AddTextOverlay {
                track_id,
                clip_id,
                name,
                timeline_start_ms,
                duration_ms,
                text,
            } => {
                if duration_ms == 0 {
                    return Err(SpliceError::InvalidOperation(
                        "text overlay duration_ms must be > 0".into(),
                    ));
                }
                let (ti, maybe_track_id) =
                    self.resolve_or_create_track(track_id, TrackType::Text, "Text")?;

                let clip_name = name.unwrap_or_else(|| {
                    let preview: String = text.content.chars().take(24).collect();
                    if preview.is_empty() {
                        "Text".to_string()
                    } else {
                        preview
                    }
                });
                let mut clip = Clip::new_text(clip_name, timeline_start_ms, duration_ms, text);
                if let Some(id) = clip_id {
                    clip.id = id;
                }
                let created_clip_id = clip.id.clone();

                self.project.tracks[ti].clips.push(clip);
                self.project.tracks[ti].sort_clips();

                let mut created_ids = Vec::new();
                if let Some(tid) = maybe_track_id {
                    created_ids.push(tid);
                }
                created_ids.push(created_clip_id);

                Ok(CommandResult {
                    created_ids,
                    description: format!("Added text overlay at {timeline_start_ms}ms"),
                })
            }

            Command::UpdateTextOverlay { clip_id, text } => {
                let (ti, ci) = self.find_clip_indices(&clip_id)?;
                self.ensure_track_unlocked(ti)?;
                let clip = &mut self.project.tracks[ti].clips[ci];
                clip.text = Some(text);
                Ok(CommandResult {
                    created_ids: Vec::new(),
                    description: format!("Updated text overlay on clip '{clip_id}'"),
                })
            }

            Command::ImportSrtClips {
                track_id,
                cues,
                style,
            } => {
                if cues.is_empty() {
                    return Ok(CommandResult {
                        created_ids: Vec::new(),
                        description: "No SRT cues to import".into(),
                    });
                }

                let (ti, maybe_track_id) =
                    self.resolve_or_create_track(track_id, TrackType::Text, "Subtitles")?;
                let base_style = style.unwrap_or_default();

                let mut created_ids = Vec::new();
                if let Some(tid) = maybe_track_id {
                    created_ids.push(tid);
                }

                let mut imported = 0usize;
                for cue in cues {
                    let duration_ms = cue.end_ms.saturating_sub(cue.start_ms);
                    if duration_ms == 0 {
                        continue;
                    }
                    let mut overlay = base_style.clone();
                    overlay.content = cue.text.clone();
                    let label = format!("Subtitle #{}", cue.index);
                    let clip = Clip::new_text(label, cue.start_ms, duration_ms, overlay);
                    created_ids.push(clip.id.clone());
                    self.project.tracks[ti].clips.push(clip);
                    imported += 1;
                }
                self.project.tracks[ti].sort_clips();

                Ok(CommandResult {
                    created_ids,
                    description: format!("Imported {imported} SRT subtitle clips"),
                })
            }

            Command::SetClipAudio { clip_id, audio } => {
                if !audio.volume.is_finite() || audio.volume < 0.0 || audio.volume > 4.0 {
                    return Err(SpliceError::InvalidOperation(format!(
                        "audio volume must be between 0.0 and 4.0, got {}",
                        audio.volume
                    )));
                }
                let (ti, ci) = self.find_clip_indices(&clip_id)?;
                self.ensure_track_unlocked(ti)?;
                self.project.tracks[ti].clips[ci].audio = audio;
                Ok(CommandResult {
                    created_ids: Vec::new(),
                    description: format!("Updated audio settings on clip '{clip_id}'"),
                })
            }

            Command::DetachAudio {
                clip_id,
                target_audio_track_id,
                new_clip_id,
            } => {
                let (src_ti, ci) = self.find_clip_indices(&clip_id)?;
                self.ensure_track_unlocked(src_ti)?;

                let src_clip = self.project.tracks[src_ti].clips[ci].clone();
                if src_clip.asset_id.is_none() {
                    return Err(SpliceError::InvalidOperation(
                        "cannot detach audio from a clip without a media asset".into(),
                    ));
                }

                let (audio_ti, maybe_track_id) =
                    self.resolve_or_create_track(target_audio_track_id, TrackType::Audio, "Audio")?;

                // Mute original clip's audio
                self.project.tracks[src_ti].clips[ci].audio.muted = true;

                // Create detached audio clip preserving original volume/fades (unmuted)
                let mut detached = src_clip;
                detached.id = new_clip_id.unwrap_or_else(|| Uuid::new_v4().to_string());
                detached.name = format!("{} (Audio)", detached.name);
                detached.audio.muted = false;
                detached.text = None;
                let detached_id = detached.id.clone();

                self.project.tracks[audio_ti].clips.push(detached);
                self.project.tracks[audio_ti].sort_clips();

                let mut created_ids = Vec::new();
                if let Some(tid) = maybe_track_id {
                    created_ids.push(tid);
                }
                created_ids.push(detached_id);

                Ok(CommandResult {
                    created_ids,
                    description: format!("Detached audio from clip '{clip_id}'"),
                })
            }

            Command::SetClipTransform { clip_id, transform } => {
                let (ti, ci) = self.find_clip_indices(&clip_id)?;
                self.ensure_track_unlocked(ti)?;
                self.project.tracks[ti].clips[ci].transform = transform;
                Ok(CommandResult {
                    created_ids: Vec::new(),
                    description: format!("Updated transform on clip '{clip_id}'"),
                })
            }

            Command::SetClipColor { clip_id, color } => {
                let (ti, ci) = self.find_clip_indices(&clip_id)?;
                self.ensure_track_unlocked(ti)?;
                self.project.tracks[ti].clips[ci].color = color;
                Ok(CommandResult {
                    created_ids: Vec::new(),
                    description: format!("Updated color on clip '{clip_id}'"),
                })
            }

            Command::AddTransition {
                clip_id,
                position,
                transition_type,
                duration_ms,
            } => {
                if duration_ms == 0 {
                    return Err(SpliceError::InvalidOperation(
                        "transition duration_ms must be > 0".into(),
                    ));
                }
                let pos = position.to_ascii_lowercase();
                if pos != "in" && pos != "out" {
                    return Err(SpliceError::InvalidOperation(format!(
                        "transition position must be 'in' or 'out', got '{position}'"
                    )));
                }
                let (ti, ci) = self.find_clip_indices(&clip_id)?;
                self.ensure_track_unlocked(ti)?;

                let transition = Transition::new(transition_type, duration_ms);
                let created_id = transition.id.clone();
                let clip = &mut self.project.tracks[ti].clips[ci];
                if pos == "in" {
                    clip.transition_in = Some(transition);
                } else {
                    clip.transition_out = Some(transition);
                }
                Ok(CommandResult {
                    created_ids: vec![created_id],
                    description: format!(
                        "Added {pos} transition ({duration_ms}ms) on clip '{clip_id}'"
                    ),
                })
            }

            Command::RemoveTransition { clip_id, position } => {
                let pos = position.to_ascii_lowercase();
                if pos != "in" && pos != "out" {
                    return Err(SpliceError::InvalidOperation(format!(
                        "transition position must be 'in' or 'out', got '{position}'"
                    )));
                }
                let (ti, ci) = self.find_clip_indices(&clip_id)?;
                self.ensure_track_unlocked(ti)?;

                let clip = &mut self.project.tracks[ti].clips[ci];
                if pos == "in" {
                    clip.transition_in = None;
                } else {
                    clip.transition_out = None;
                }
                Ok(CommandResult {
                    created_ids: Vec::new(),
                    description: format!("Removed {pos} transition on clip '{clip_id}'"),
                })
            }

            Command::SetKeyframe { clip_id, keyframe } => {
                if !keyframe.value.is_finite() {
                    return Err(SpliceError::InvalidOperation(
                        "keyframe value must be finite".into(),
                    ));
                }
                let (ti, ci) = self.find_clip_indices(&clip_id)?;
                self.ensure_track_unlocked(ti)?;

                let clip = &mut self.project.tracks[ti].clips[ci];
                if let Some(existing) = clip
                    .keyframes
                    .iter_mut()
                    .find(|kf| kf.property == keyframe.property && kf.time_ms == keyframe.time_ms)
                {
                    *existing = keyframe.clone();
                } else {
                    clip.keyframes.push(keyframe.clone());
                }
                clip.keyframes.sort_by_key(|kf| (kf.time_ms, kf.property));

                Ok(CommandResult {
                    created_ids: Vec::new(),
                    description: format!(
                        "Set {:?} keyframe at {}ms on clip '{clip_id}'",
                        keyframe.property, keyframe.time_ms
                    ),
                })
            }

            Command::DeleteKeyframe {
                clip_id,
                property,
                time_ms,
            } => {
                let (ti, ci) = self.find_clip_indices(&clip_id)?;
                self.ensure_track_unlocked(ti)?;

                let clip = &mut self.project.tracks[ti].clips[ci];
                clip.keyframes
                    .retain(|kf| !(kf.property == property && kf.time_ms == time_ms));

                Ok(CommandResult {
                    created_ids: Vec::new(),
                    description: format!(
                        "Deleted {:?} keyframe at {}ms on clip '{clip_id}'",
                        property, time_ms
                    ),
                })
            }

            Command::SetPlayhead { position_ms } => {
                self.project.playhead_ms = position_ms;
                Ok(CommandResult {
                    created_ids: Vec::new(),
                    description: format!("Set playhead to {position_ms}ms"),
                })
            }

            Command::AddAsset { asset } => {
                let id = asset.id.clone();
                let name = asset.name.clone();
                if let Some(existing) = self.project.assets.iter_mut().find(|a| a.id == id) {
                    *existing = asset;
                } else {
                    self.project.assets.push(asset);
                }
                Ok(CommandResult {
                    created_ids: vec![id],
                    description: format!("Added media asset '{name}'"),
                })
            }

            Command::RenameProject { name } => {
                self.project.name = name.clone();
                Ok(CommandResult {
                    created_ids: Vec::new(),
                    description: format!("Renamed project to '{name}'"),
                })
            }

            Command::Batch(commands) => {
                let mut created_ids = Vec::new();
                let count = commands.len();
                for sub in commands {
                    let res = self.apply_command(sub)?;
                    created_ids.extend(res.created_ids);
                }
                Ok(CommandResult {
                    created_ids,
                    description: format!("Executed batch of {count} commands"),
                })
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::MediaType;

    fn sample_asset() -> MediaAsset {
        MediaAsset {
            id: "asset-1".into(),
            name: "intro.mp4".into(),
            path: "/tmp/intro.mp4".into(),
            proxy_path: None,
            media_type: MediaType::Video,
            duration_ms: 10_000,
            width: Some(1920),
            height: Some(1080),
            fps: Some(30.0),
            has_audio: true,
            waveform_peaks: vec![0.2, 0.8, 0.5],
        }
    }

    #[test]
    fn clip_lifecycle_split_trim_move_speed_and_undo_redo() {
        let mut engine = TimelineEngine::new_empty("Demo");
        let video_track_id = engine.project().tracks[0].id.clone();

        engine
            .execute(Command::AddAsset {
                asset: sample_asset(),
            })
            .unwrap();

        let mut clip = Clip::new_media("asset-1", "Intro", 0, 10_000);
        clip.id = "clip-1".into();
        engine
            .execute(Command::AddClip {
                track_id: video_track_id.clone(),
                clip,
            })
            .unwrap();
        assert_eq!(engine.total_duration_ms(), 10_000);

        // Split at 4000ms
        let split_res = engine
            .execute(Command::SplitClip {
                clip_id: "clip-1".into(),
                split_at_ms: 4_000,
                right_clip_id: Some("clip-2".into()),
            })
            .unwrap();
        assert_eq!(split_res.created_ids, vec!["clip-2".to_string()]);
        let (_, left) = engine.find_clip("clip-1").unwrap();
        let (_, right) = engine.find_clip("clip-2").unwrap();
        assert_eq!(left.timeline_end_ms(), 4_000);
        assert_eq!(right.timeline_start_ms, 4_000);
        assert_eq!(right.source_in_ms, 4_000);
        assert_eq!(right.source_out_ms, 10_000);

        // Speed up right clip to 2.0x -> 6000ms source becomes 3000ms timeline
        engine
            .execute(Command::SetClipSpeed {
                clip_id: "clip-2".into(),
                speed: 2.0,
            })
            .unwrap();
        assert_eq!(engine.find_clip("clip-2").unwrap().1.timeline_duration_ms(), 3_000);
        assert_eq!(engine.total_duration_ms(), 7_000);

        // Trim left clip
        engine
            .execute(Command::TrimClip {
                clip_id: "clip-1".into(),
                new_timeline_start_ms: Some(500),
                new_source_in_ms: Some(500),
                new_source_out_ms: Some(3_500),
            })
            .unwrap();
        assert_eq!(engine.find_clip("clip-1").unwrap().1.timeline_start_ms, 500);
        assert_eq!(engine.find_clip("clip-1").unwrap().1.timeline_duration_ms(), 3_000);

        // Move right clip
        engine
            .execute(Command::MoveClip {
                clip_id: "clip-2".into(),
                new_start_ms: 5_000,
                target_track_id: None,
            })
            .unwrap();
        assert_eq!(engine.total_duration_ms(), 8_000);

        // Undo move & redo move
        assert!(engine.undo().unwrap());
        assert_eq!(engine.find_clip("clip-2").unwrap().1.timeline_start_ms, 4_000);
        assert!(engine.redo().unwrap());
        assert_eq!(engine.find_clip("clip-2").unwrap().1.timeline_start_ms, 5_000);
    }

    #[test]
    fn batch_is_atomic_on_error_and_single_undo_step() {
        let mut engine = TimelineEngine::new_empty("Batch Test");
        let video_track_id = engine.project().tracks[0].id.clone();

        let mut clip = Clip::new_media("asset-1", "Clip A", 0, 5_000);
        clip.id = "clip-a".into();
        engine
            .execute(Command::AddClip {
                track_id: video_track_id,
                clip,
            })
            .unwrap();

        // Failing batch should roll back completely
        let failing = Command::Batch(vec![
            Command::MoveClip {
                clip_id: "clip-a".into(),
                new_start_ms: 2_000,
                target_track_id: None,
            },
            Command::DeleteClip {
                clip_id: "does-not-exist".into(),
            },
        ]);
        assert!(engine.execute(failing).is_err());
        assert_eq!(engine.find_clip("clip-a").unwrap().1.timeline_start_ms, 0);

        // Succeeding batch is 1 undo step
        let undo_before = engine.undo_len();
        engine
            .execute(Command::Batch(vec![
                Command::MoveClip {
                    clip_id: "clip-a".into(),
                    new_start_ms: 1_000,
                    target_track_id: None,
                },
                Command::SetClipSpeed {
                    clip_id: "clip-a".into(),
                    speed: 2.0,
                },
            ]))
            .unwrap();
        assert_eq!(engine.undo_len(), undo_before + 1);
        engine.undo().unwrap();
        let (_, c) = engine.find_clip("clip-a").unwrap();
        assert_eq!(c.timeline_start_ms, 0);
        assert_eq!(c.speed, 1.0);
    }

    #[test]
    fn detach_audio_mutes_video_and_creates_audio_clip() {
        let mut engine = TimelineEngine::new_empty("Audio Test");
        let video_track_id = engine.project().tracks[0].id.clone();

        let mut clip = Clip::new_media("asset-1", "Interview", 1_000, 8_000);
        clip.id = "vid-1".into();
        clip.audio.volume = 1.25;
        engine
            .execute(Command::AddClip {
                track_id: video_track_id,
                clip,
            })
            .unwrap();

        let res = engine
            .execute(Command::DetachAudio {
                clip_id: "vid-1".into(),
                target_audio_track_id: None,
                new_clip_id: Some("aud-1".into()),
            })
            .unwrap();
        assert!(res.created_ids.contains(&"aud-1".to_string()));

        let (_, orig) = engine.find_clip("vid-1").unwrap();
        assert!(orig.audio.muted);

        let (aud_track, detached) = engine.find_clip("aud-1").unwrap();
        assert_eq!(aud_track.track_type, TrackType::Audio);
        assert!(!detached.audio.muted);
        assert_eq!(detached.audio.volume, 1.25);
        assert_eq!(detached.timeline_start_ms, 1_000);
        assert_eq!(detached.asset_id.as_deref(), Some("asset-1"));
    }

    #[test]
    fn text_overlay_srt_import_and_snap_and_save_load() {
        let mut engine = TimelineEngine::new_empty("Text & Save");
        let res = engine
            .execute(Command::AddTextOverlay {
                track_id: None,
                clip_id: Some("txt-1".into()),
                name: None,
                timeline_start_ms: 2_000,
                duration_ms: 3_000,
                text: TextOverlay {
                    content: "Hello World".into(),
                    ..TextOverlay::default()
                },
            })
            .unwrap();
        assert!(res.created_ids.contains(&"txt-1".to_string()));

        // Snap near 2000ms and 5000ms
        assert_eq!(engine.snap_position_ms(2_080, 150, None), 2_000);
        assert_eq!(engine.snap_position_ms(4_920, 150, None), 5_000);
        assert_eq!(engine.snap_position_ms(2_080, 150, Some("txt-1")), 2_080);

        // Import SRT cues
        let cues = vec![SrtCue {
            index: 1,
            start_ms: 6_000,
            end_ms: 8_000,
            text: "Subtitle line".into(),
        }];
        engine
            .execute(Command::ImportSrtClips {
                track_id: None,
                cues,
                style: None,
            })
            .unwrap();
        assert_eq!(engine.total_duration_ms(), 8_000);

        // Save and load .splice JSON
        let tmp_path = std::env::temp_dir().join(format!("splice_test_{}.splice", Uuid::new_v4()));
        engine.save_project(&tmp_path).unwrap();
        let loaded = TimelineEngine::load_project(&tmp_path).unwrap();
        assert_eq!(loaded.project(), engine.project());
        let _ = fs::remove_file(&tmp_path);
    }

    #[test]
    fn undo_history_caps_at_200() {
        let mut engine = TimelineEngine::new_empty("Undo Cap");
        for i in 0..210 {
            engine
                .execute(Command::RenameProject {
                    name: format!("Rev {i}"),
                })
                .unwrap();
        }
        assert_eq!(engine.undo_len(), MAX_UNDO_HISTORY);
    }

    #[test]
    fn transitions_and_keyframes_commands_upsert_sort_delete_and_undo() {
        use crate::model::EasingType;

        let mut engine = TimelineEngine::new_empty("M3 Test");
        let video_track_id = engine.project().tracks[0].id.clone();

        let mut clip = Clip::new_media("asset-1", "Shot", 0, 5_000);
        clip.id = "c1".into();
        engine
            .execute(Command::AddClip {
                track_id: video_track_id,
                clip,
            })
            .unwrap();

        engine
            .execute(Command::AddTransition {
                clip_id: "c1".into(),
                position: "in".into(),
                transition_type: TransitionType::Crossfade,
                duration_ms: 500,
            })
            .unwrap();
        engine
            .execute(Command::AddTransition {
                clip_id: "c1".into(),
                position: "out".into(),
                transition_type: TransitionType::WipeLeft,
                duration_ms: 400,
            })
            .unwrap();
        let (_, c) = engine.find_clip("c1").unwrap();
        assert_eq!(
            c.transition_in.as_ref().unwrap().transition_type,
            TransitionType::Crossfade
        );
        assert_eq!(c.transition_out.as_ref().unwrap().duration_ms, 400);

        engine
            .execute(Command::RemoveTransition {
                clip_id: "c1".into(),
                position: "out".into(),
            })
            .unwrap();
        assert!(engine.find_clip("c1").unwrap().1.transition_out.is_none());

        // Set keyframes out of order and upsert
        engine
            .execute(Command::SetKeyframe {
                clip_id: "c1".into(),
                keyframe: Keyframe {
                    time_ms: 2_000,
                    property: KeyframeProperty::Opacity,
                    value: 0.5,
                    easing: EasingType::EaseOut,
                },
            })
            .unwrap();
        engine
            .execute(Command::SetKeyframe {
                clip_id: "c1".into(),
                keyframe: Keyframe {
                    time_ms: 0,
                    property: KeyframeProperty::Opacity,
                    value: 0.0,
                    easing: EasingType::EaseIn,
                },
            })
            .unwrap();
        engine
            .execute(Command::SetKeyframe {
                clip_id: "c1".into(),
                keyframe: Keyframe {
                    time_ms: 2_000,
                    property: KeyframeProperty::Opacity,
                    value: 1.0,
                    easing: EasingType::EaseInOut,
                },
            })
            .unwrap();

        let (_, c) = engine.find_clip("c1").unwrap();
        assert_eq!(c.keyframes.len(), 2);
        assert_eq!(c.keyframes[0].time_ms, 0);
        assert_eq!(c.keyframes[1].time_ms, 2_000);
        assert_eq!(c.keyframes[1].value, 1.0);

        engine
            .execute(Command::DeleteKeyframe {
                clip_id: "c1".into(),
                property: KeyframeProperty::Opacity,
                time_ms: 0,
            })
            .unwrap();
        assert_eq!(engine.find_clip("c1").unwrap().1.keyframes.len(), 1);

        engine.undo().unwrap();
        assert_eq!(engine.find_clip("c1").unwrap().1.keyframes.len(), 2);
    }
}
