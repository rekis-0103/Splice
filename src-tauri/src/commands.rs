use std::path::PathBuf;
use std::sync::Arc;

use splice_core::export::ExportSettings;
use splice_core::{
    detect_silence, export_project_srt, extract_waveform_peaks, parse_srt, probe_media, Command,
    MediaAsset, Project, ProjectSettings, SilenceSegment, TimelineEngine,
};
use tauri::State;

use crate::export_runner::{cancel_export_task, start_export_task};
use crate::state::{AiActivityEntry, AppState, FrameCaptureResponse, HistoryStatus, McpStatus};

const DEFAULT_WAVEFORM_BUCKETS: usize = 200;

fn lock_engine(
    state: &AppState,
) -> Result<std::sync::MutexGuard<'_, TimelineEngine>, String> {
    state
        .engine
        .lock()
        .map_err(|_| "Timeline engine lock poisoned".to_string())
}

#[tauri::command]
pub fn get_project(state: State<'_, Arc<AppState>>) -> Result<Project, String> {
    let engine = lock_engine(&state)?;
    Ok(engine.project().clone())
}

#[tauri::command]
pub fn new_project(
    state: State<'_, Arc<AppState>>,
    name: Option<String>,
    width: Option<u32>,
    height: Option<u32>,
    fps: Option<f64>,
) -> Result<Project, String> {
    let mut project = Project::new(name.unwrap_or_else(|| "Untitled Project".to_string()));
    let mut settings = ProjectSettings::default();
    if let Some(w) = width {
        settings.width = w.max(16);
    }
    if let Some(h) = height {
        settings.height = h.max(16);
    }
    if let Some(f) = fps {
        if f.is_finite() && f > 0.0 {
            settings.fps = f;
        }
    }
    project.settings = settings;

    let mut engine = lock_engine(&state)?;
    *engine = TimelineEngine::new(project.clone());
    drop(engine);

    state.events.emit_state_updated(&project);
    Ok(project)
}

#[tauri::command]
pub fn save_project(state: State<'_, Arc<AppState>>, path: String) -> Result<(), String> {
    let engine = lock_engine(&state)?;
    engine
        .save_project(&PathBuf::from(path))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn load_project(state: State<'_, Arc<AppState>>, path: String) -> Result<Project, String> {
    let loaded = TimelineEngine::load_project(&PathBuf::from(path)).map_err(|e| e.to_string())?;
    let project = loaded.project().clone();

    let mut engine = lock_engine(&state)?;
    *engine = loaded;
    drop(engine);

    state.events.emit_state_updated(&project);
    Ok(project)
}

pub async fn import_media_internal(
    state: &Arc<AppState>,
    path: String,
    name_override: Option<String>,
) -> Result<MediaAsset, String> {
    let file_path = PathBuf::from(&path);
    let mut asset = tokio::task::spawn_blocking(move || {
        let mut probed = probe_media(&file_path)?;
        if probed.has_audio {
            match extract_waveform_peaks(&file_path, DEFAULT_WAVEFORM_BUCKETS) {
                Ok(peaks) => probed.waveform_peaks = peaks,
                Err(err) => {
                    tracing::warn!(
                        "Failed to extract waveform peaks for '{}': {err}",
                        file_path.display()
                    );
                }
            }
        }
        Ok::<MediaAsset, splice_core::SpliceError>(probed)
    })
    .await
    .map_err(|e| format!("Background media import task failed: {e}"))?
    .map_err(|e| e.to_string())?;

    if let Some(name) = name_override {
        if !name.trim().is_empty() {
            asset.name = name;
        }
    }

    let project = {
        let mut engine = lock_engine(state)?;
        engine
            .execute(Command::AddAsset {
                asset: asset.clone(),
            })
            .map_err(|e| e.to_string())?;
        engine.project().clone()
    };

    state.events.emit_state_updated(&project);
    Ok(asset)
}

#[tauri::command]
pub async fn import_media(
    state: State<'_, Arc<AppState>>,
    path: String,
) -> Result<MediaAsset, String> {
    import_media_internal(state.inner(), path, None).await
}

#[tauri::command]
pub fn execute_command(
    state: State<'_, Arc<AppState>>,
    command: Command,
) -> Result<Project, String> {
    let playhead_target = match &command {
        Command::SetPlayhead { position_ms } => Some(*position_ms),
        _ => None,
    };

    let project = {
        let mut engine = lock_engine(&state)?;
        engine.execute(command).map_err(|e| e.to_string())?;
        engine.project().clone()
    };

    if let Some(pos) = playhead_target {
        state.events.emit_seek_playhead(pos);
    }
    state.events.emit_state_updated(&project);
    Ok(project)
}

#[tauri::command]
pub fn undo(state: State<'_, Arc<AppState>>) -> Result<Project, String> {
    let project = {
        let mut engine = lock_engine(&state)?;
        engine.undo().map_err(|e| e.to_string())?;
        engine.project().clone()
    };
    state.events.emit_state_updated(&project);
    Ok(project)
}

#[tauri::command]
pub fn redo(state: State<'_, Arc<AppState>>) -> Result<Project, String> {
    let project = {
        let mut engine = lock_engine(&state)?;
        engine.redo().map_err(|e| e.to_string())?;
        engine.project().clone()
    };
    state.events.emit_state_updated(&project);
    Ok(project)
}

#[tauri::command]
pub fn get_history_status(state: State<'_, Arc<AppState>>) -> Result<HistoryStatus, String> {
    let engine = lock_engine(&state)?;
    Ok(HistoryStatus {
        can_undo: engine.can_undo(),
        can_redo: engine.can_redo(),
        undo_count: engine.undo_len(),
        redo_count: engine.redo_len(),
    })
}

#[tauri::command]
pub async fn detect_silence_for_asset(
    state: State<'_, Arc<AppState>>,
    asset_id: String,
    threshold_db: Option<f32>,
    min_duration_ms: Option<u64>,
) -> Result<Vec<SilenceSegment>, String> {
    let asset_path = {
        let engine = lock_engine(&state)?;
        engine
            .find_asset(&asset_id)
            .map(|a| PathBuf::from(&a.path))
            .ok_or_else(|| format!("Asset not found: {asset_id}"))?
    };

    let threshold = threshold_db.unwrap_or(-35.0);
    let min_dur = min_duration_ms.unwrap_or(500);

    tokio::task::spawn_blocking(move || detect_silence(&asset_path, threshold, min_dur))
        .await
        .map_err(|e| format!("Background silence detection task failed: {e}"))?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn export_srt_file(
    state: State<'_, Arc<AppState>>,
    path: String,
    track_id: Option<String>,
) -> Result<String, String> {
    let srt_text = {
        let engine = lock_engine(&state)?;
        export_project_srt(engine.project(), track_id.as_deref())
    };

    std::fs::write(&path, &srt_text)
        .map_err(|e| format!("Failed to write SRT file '{path}': {e}"))?;
    Ok(srt_text)
}

#[tauri::command]
pub fn import_srt_text(
    state: State<'_, Arc<AppState>>,
    srt_content: String,
    track_id: Option<String>,
) -> Result<Project, String> {
    let cues = parse_srt(&srt_content).map_err(|e| e.to_string())?;
    let project = {
        let mut engine = lock_engine(&state)?;
        engine
            .execute(Command::ImportSrtClips {
                track_id,
                cues,
                style: None,
            })
            .map_err(|e| e.to_string())?;
        engine.project().clone()
    };
    state.events.emit_state_updated(&project);
    Ok(project)
}

#[tauri::command]
pub fn get_mcp_status(state: State<'_, Arc<AppState>>) -> Result<McpStatus, String> {
    Ok(state.mcp_status())
}

#[tauri::command]
pub fn get_ai_activity(state: State<'_, Arc<AppState>>) -> Result<Vec<AiActivityEntry>, String> {
    let log = state
        .ai_activity
        .lock()
        .map_err(|_| "ai_activity lock poisoned".to_string())?;
    Ok(log.clone())
}

#[tauri::command]
pub fn submit_frame_capture(
    state: State<'_, Arc<AppState>>,
    request_id: String,
    image_base64: String,
    width: u32,
    height: u32,
    error: Option<String>,
) -> Result<(), String> {
    state.resolve_capture(FrameCaptureResponse {
        request_id,
        image_base64,
        width,
        height,
        error,
    })
}

/// UI-only FFmpeg export command. Intentionally NEVER exposed to MCP.
#[tauri::command]
pub async fn start_export(
    state: State<'_, Arc<AppState>>,
    settings: ExportSettings,
) -> Result<String, String> {
    start_export_task(state.inner().clone(), settings).await
}

/// UI-only FFmpeg export cancellation command. Intentionally NEVER exposed to MCP.
#[tauri::command]
pub fn cancel_export(state: State<'_, Arc<AppState>>) -> Result<(), String> {
    cancel_export_task(state.inner())
}
