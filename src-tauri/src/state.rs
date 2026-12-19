use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use splice_core::{Project, TimelineEngine};
use tauri::{AppHandle, Emitter};
use tokio::sync::oneshot;

pub const DEFAULT_MCP_PORT: u16 = 41920;

pub const EVENT_STATE_UPDATED: &str = "splice://state-updated";
pub const EVENT_AI_ACTIVITY: &str = "splice://ai-activity";
pub const EVENT_SEEK_PLAYHEAD: &str = "splice://seek-playhead";
pub const EVENT_CAPTURE_FRAME: &str = "splice://capture-frame";
pub const EVENT_CAPTURE_STORYBOARD: &str = "splice://capture-storyboard";
pub const EVENT_EXPORT_PROGRESS: &str = "splice://export-progress";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiActivityEntry {
    pub id: String,
    pub timestamp: String,
    pub tool: String,
    pub summary: String,
    pub success: bool,
    pub mutating: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrameCaptureResponse {
    pub request_id: String,
    pub image_base64: String,
    pub width: u32,
    pub height: u32,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureFrameRequest {
    pub request_id: String,
    pub timestamp_ms: u64,
    pub max_width: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureStoryboardRequest {
    pub request_id: String,
    pub start_ms: u64,
    pub end_ms: u64,
    pub count: u32,
    pub tile_width: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeekPlayheadPayload {
    pub timestamp_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpStatus {
    pub port: u16,
    pub running: bool,
    pub stdio_binary_path: String,
    pub sample_config_json: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryStatus {
    pub can_undo: bool,
    pub can_redo: bool,
    pub undo_count: usize,
    pub redo_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportProgress {
    pub percent: f32,
    pub current_ms: u64,
    pub total_ms: u64,
    pub status: String,
    pub output_path: String,
    pub error: Option<String>,
}

pub trait EventSink: Send + Sync {
    fn emit_state_updated(&self, project: &Project);
    fn emit_ai_activity(&self, entry: &AiActivityEntry);
    fn emit_seek_playhead(&self, timestamp_ms: u64);
    fn emit_capture_frame(&self, req: &CaptureFrameRequest);
    fn emit_capture_storyboard(&self, req: &CaptureStoryboardRequest);
    fn emit_export_progress(&self, progress: &ExportProgress);
}

pub struct TauriEventSink {
    app: AppHandle,
}

impl TauriEventSink {
    pub fn new(app: AppHandle) -> Self {
        Self { app }
    }
}

impl EventSink for TauriEventSink {
    fn emit_state_updated(&self, project: &Project) {
        let _ = self.app.emit(EVENT_STATE_UPDATED, project);
    }

    fn emit_ai_activity(&self, entry: &AiActivityEntry) {
        let _ = self.app.emit(EVENT_AI_ACTIVITY, entry);
    }

    fn emit_seek_playhead(&self, timestamp_ms: u64) {
        let _ = self
            .app
            .emit(EVENT_SEEK_PLAYHEAD, SeekPlayheadPayload { timestamp_ms });
    }

    fn emit_capture_frame(&self, req: &CaptureFrameRequest) {
        let _ = self.app.emit(EVENT_CAPTURE_FRAME, req);
    }

    fn emit_capture_storyboard(&self, req: &CaptureStoryboardRequest) {
        let _ = self.app.emit(EVENT_CAPTURE_STORYBOARD, req);
    }

    fn emit_export_progress(&self, progress: &ExportProgress) {
        let _ = self.app.emit(EVENT_EXPORT_PROGRESS, progress);
    }
}

#[derive(Default)]
pub struct NoopEventSink;

impl EventSink for NoopEventSink {
    fn emit_state_updated(&self, _project: &Project) {}
    fn emit_ai_activity(&self, _entry: &AiActivityEntry) {}
    fn emit_seek_playhead(&self, _timestamp_ms: u64) {}
    fn emit_capture_frame(&self, _req: &CaptureFrameRequest) {}
    fn emit_capture_storyboard(&self, _req: &CaptureStoryboardRequest) {}
    fn emit_export_progress(&self, _progress: &ExportProgress) {}
}

pub type CaptureSender = oneshot::Sender<Result<FrameCaptureResponse, String>>;

pub struct AppState {
    pub engine: Mutex<TimelineEngine>,
    pub ai_activity: Mutex<Vec<AiActivityEntry>>,
    pub mcp_port: u16,
    pub mcp_running: AtomicBool,
    pub pending_captures: Mutex<HashMap<String, CaptureSender>>,
    pub export_cancel: Mutex<Option<oneshot::Sender<()>>>,
    pub events: Arc<dyn EventSink>,
}

impl AppState {
    pub fn new(mcp_port: u16, events: Arc<dyn EventSink>) -> Self {
        Self {
            engine: Mutex::new(TimelineEngine::new(Project::default())),
            ai_activity: Mutex::new(Vec::new()),
            mcp_port,
            mcp_running: AtomicBool::new(false),
            pending_captures: Mutex::new(HashMap::new()),
            export_cancel: Mutex::new(None),
            events,
        }
    }

    pub fn new_for_test() -> Arc<Self> {
        Arc::new(Self::new(DEFAULT_MCP_PORT, Arc::new(NoopEventSink)))
    }

    pub fn is_mcp_running(&self) -> bool {
        self.mcp_running.load(Ordering::Relaxed)
    }

    pub fn set_mcp_running(&self, running: bool) {
        self.mcp_running.store(running, Ordering::Relaxed);
    }

    pub fn record_activity(
        &self,
        tool: impl Into<String>,
        summary: impl Into<String>,
        success: bool,
        mutating: bool,
    ) -> AiActivityEntry {
        let entry = AiActivityEntry {
            id: uuid::Uuid::new_v4().to_string(),
            timestamp: chrono::Utc::now().to_rfc3339(),
            tool: tool.into(),
            summary: summary.into(),
            success,
            mutating,
        };
        if let Ok(mut log) = self.ai_activity.lock() {
            log.push(entry.clone());
            if log.len() > 500 {
                let overflow = log.len() - 500;
                log.drain(0..overflow);
            }
        }
        self.events.emit_ai_activity(&entry);
        entry
    }

    pub fn register_capture(&self, request_id: String) -> oneshot::Receiver<Result<FrameCaptureResponse, String>> {
        let (tx, rx) = oneshot::channel();
        if let Ok(mut map) = self.pending_captures.lock() {
            map.insert(request_id, tx);
        }
        rx
    }

    pub fn remove_pending_capture(&self, request_id: &str) {
        if let Ok(mut map) = self.pending_captures.lock() {
            map.remove(request_id);
        }
    }

    pub fn resolve_capture(&self, response: FrameCaptureResponse) -> Result<(), String> {
        let sender = {
            let mut map = self
                .pending_captures
                .lock()
                .map_err(|_| "pending_captures lock poisoned".to_string())?;
            map.remove(&response.request_id)
        };

        if let Some(tx) = sender {
            let result = if let Some(err) = response.error.clone() {
                Err(err)
            } else {
                Ok(response)
            };
            let _ = tx.send(result);
            Ok(())
        } else {
            Err(format!(
                "No pending frame capture request found for id '{}'",
                response.request_id
            ))
        }
    }

    pub fn stdio_binary_path(&self) -> String {
        if let Ok(exe) = std::env::current_exe() {
            if let Some(dir) = exe.parent() {
                let bin_name = if cfg!(windows) {
                    "splice-mcp.exe"
                } else {
                    "splice-mcp"
                };
                return dir.join(bin_name).to_string_lossy().to_string();
            }
        }
        if cfg!(windows) {
            "splice-mcp.exe".to_string()
        } else {
            "splice-mcp".to_string()
        }
    }

    pub fn mcp_status(&self) -> McpStatus {
        let bin_path = self.stdio_binary_path();
        let url = format!("http://127.0.0.1:{}", self.mcp_port);
        let config = serde_json::json!({
            "mcpServers": {
                "splice": {
                    "command": bin_path,
                    "env": {
                        "SPLICE_MCP_URL": url
                    }
                }
            }
        });
        let sample_config_json =
            serde_json::to_string_pretty(&config).unwrap_or_else(|_| "{}".to_string());

        McpStatus {
            port: self.mcp_port,
            running: self.is_mcp_running(),
            stdio_binary_path: bin_path,
            sample_config_json,
        }
    }
}
