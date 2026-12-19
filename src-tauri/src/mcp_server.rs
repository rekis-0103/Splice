use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use axum::body::Body;
use axum::extract::{Path as AxumPath, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use splice_core::{
    compute_audio_levels, detect_silence, export_project_srt, parse_srt, AudioSettings, Clip,
    Command, EasingType, Keyframe, KeyframeProperty, MediaType, TextOverlay, TimelineEngine,
    TrackType, TransitionType,
};
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio_util::io::ReaderStream;
use tower_http::cors::CorsLayer;

use crate::commands::import_media_internal;
use crate::state::{AppState, CaptureFrameRequest, CaptureStoryboardRequest};

const CAPTURE_TIMEOUT: Duration = Duration::from_secs(10);
const MCP_PROTOCOL_VERSION: &str = "2024-11-05";

/// Security denylist: Splice MCP strictly forbids video export, rendering, and disk file deletion.
const FORBIDDEN_TOOLS: &[&str] = &[
    "export_video",
    "start_export",
    "cancel_export",
    "render_video",
    "render",
    "delete_file",
    "remove_file",
];

#[derive(Debug, Deserialize)]
pub struct McpCallRequest {
    pub tool: String,
    #[serde(default)]
    pub arguments: Value,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct McpCallResponse {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub content: Option<Vec<Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl McpCallResponse {
    fn ok_content(content: Vec<Value>) -> Self {
        Self {
            ok: true,
            content: Some(content),
            error: None,
        }
    }

    fn err(message: impl Into<String>) -> Self {
        Self {
            ok: false,
            content: None,
            error: Some(message.into()),
        }
    }
}

#[derive(Debug, Deserialize)]
struct JsonRpcRequest {
    #[allow(dead_code)]
    jsonrpc: Option<String>,
    #[serde(default)]
    id: Option<Value>,
    method: String,
    #[serde(default)]
    params: Option<Value>,
}

pub fn build_router(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/api/health", get(health_handler))
        .route("/api/media/{asset_id}", get(media_stream_handler))
        .route("/api/mcp/call", post(mcp_call_handler))
        .route("/mcp", post(mcp_jsonrpc_handler))
        .layer(CorsLayer::permissive())
        .with_state(state)
}

pub async fn serve(state: Arc<AppState>) -> anyhow::Result<()> {
    let addr = SocketAddr::from(([127, 0, 0, 1], state.mcp_port));
    let listener = tokio::net::TcpListener::bind(addr).await?;
    state.set_mcp_running(true);
    tracing::info!("Splice embedded MCP HTTP bridge listening on http://{addr}");

    let router = build_router(state.clone());
    let result = axum::serve(listener, router).await;
    state.set_mcp_running(false);
    result.map_err(Into::into)
}

async fn health_handler(State(state): State<Arc<AppState>>) -> Json<Value> {
    Json(json!({
        "status": "ok",
        "app": "splice",
        "port": state.mcp_port
    }))
}

fn content_type_for_path(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("mp4") | Some("m4v") => "video/mp4",
        Some("webm") => "video/webm",
        Some("mov") => "video/quicktime",
        Some("mkv") => "video/x-matroska",
        Some("mp3") => "audio/mpeg",
        Some("wav") => "audio/wav",
        Some("m4a") | Some("aac") => "audio/mp4",
        Some("ogg") => "audio/ogg",
        Some("flac") => "audio/flac",
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("gif") => "image/gif",
        _ => "application/octet-stream",
    }
}

fn parse_byte_range(range_header: &str, total_len: u64) -> Option<(u64, u64)> {
    if total_len == 0 {
        return None;
    }
    let spec = range_header.trim().strip_prefix("bytes=")?;
    let first_range = spec.split(',').next()?.trim();
    let (start_str, end_str) = first_range.split_once('-')?;

    if start_str.is_empty() {
        // Suffix byte range: bytes=-500
        let suffix: u64 = end_str.trim().parse().ok()?;
        if suffix == 0 {
            return None;
        }
        let start = total_len.saturating_sub(suffix);
        return Some((start, total_len - 1));
    }

    let start: u64 = start_str.trim().parse().ok()?;
    if start >= total_len {
        return None;
    }

    let end = if end_str.trim().is_empty() {
        total_len - 1
    } else {
        let parsed_end: u64 = end_str.trim().parse().ok()?;
        parsed_end.min(total_len - 1)
    };

    if end < start {
        return None;
    }
    Some((start, end))
}

async fn media_stream_handler(
    State(state): State<Arc<AppState>>,
    AxumPath(asset_id): AxumPath<String>,
    headers: HeaderMap,
) -> Response {
    let file_path = {
        let Ok(engine) = state.engine.lock() else {
            return (StatusCode::INTERNAL_SERVER_ERROR, "Engine lock poisoned").into_response();
        };
        let Some(asset) = engine.find_asset(&asset_id) else {
            return (StatusCode::NOT_FOUND, format!("Asset not found: {asset_id}")).into_response();
        };
        if let Some(proxy) = asset.proxy_path.as_deref().filter(|p| !p.trim().is_empty()) {
            let proxy_pb = PathBuf::from(proxy);
            if proxy_pb.exists() {
                proxy_pb
            } else {
                PathBuf::from(&asset.path)
            }
        } else {
            PathBuf::from(&asset.path)
        }
    };

    let Ok(mut file) = tokio::fs::File::open(&file_path).await else {
        return (
            StatusCode::NOT_FOUND,
            format!("Media file not found on disk: {}", file_path.display()),
        )
            .into_response();
    };

    let Ok(meta) = file.metadata().await else {
        return (StatusCode::INTERNAL_SERVER_ERROR, "Failed to read file metadata").into_response();
    };
    let total_len = meta.len();
    let mime = content_type_for_path(&file_path);

    if let Some(range_val) = headers.get(header::RANGE).and_then(|v| v.to_str().ok()) {
        let Some((start, end)) = parse_byte_range(range_val, total_len) else {
            return Response::builder()
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(header::CONTENT_RANGE, format!("bytes */{total_len}"))
                .header(header::ACCEPT_RANGES, "bytes")
                .body(Body::empty())
                .unwrap_or_else(|_| StatusCode::RANGE_NOT_SATISFIABLE.into_response());
        };

        let chunk_len = end - start + 1;
        if file.seek(std::io::SeekFrom::Start(start)).await.is_err() {
            return (StatusCode::INTERNAL_SERVER_ERROR, "Failed to seek media file").into_response();
        }
        let limited = file.take(chunk_len);
        let stream = ReaderStream::new(limited);

        return Response::builder()
            .status(StatusCode::PARTIAL_CONTENT)
            .header(header::CONTENT_TYPE, mime)
            .header(header::ACCEPT_RANGES, "bytes")
            .header(
                header::CONTENT_RANGE,
                format!("bytes {start}-{end}/{total_len}"),
            )
            .header(header::CONTENT_LENGTH, chunk_len.to_string())
            .body(Body::from_stream(stream))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
    }

    let stream = ReaderStream::new(file);
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, total_len.to_string())
        .body(Body::from_stream(stream))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

async fn mcp_call_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<McpCallRequest>,
) -> Json<McpCallResponse> {
    let args = if req.arguments.is_null() {
        json!({})
    } else {
        req.arguments
    };
    let resp = dispatch_tool(&state, &req.tool, args).await;
    Json(resp)
}

async fn mcp_jsonrpc_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<JsonRpcRequest>,
) -> (StatusCode, Json<Value>) {
    let id = req.id.clone().unwrap_or(Value::Null);

    match req.method.as_str() {
        "initialize" => (
            StatusCode::OK,
            Json(json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": {
                    "protocolVersion": MCP_PROTOCOL_VERSION,
                    "capabilities": {
                        "tools": { "listChanged": false }
                    },
                    "serverInfo": {
                        "name": "splice-mcp",
                        "version": env!("CARGO_PKG_VERSION")
                    }
                }
            })),
        ),
        "notifications/initialized" => (
            StatusCode::ACCEPTED,
            Json(json!({ "ok": true })),
        ),
        "ping" => (
            StatusCode::OK,
            Json(json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": {}
            })),
        ),
        "tools/list" => (
            StatusCode::OK,
            Json(json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": {
                    "tools": tool_definitions()
                }
            })),
        ),
        "tools/call" => {
            let params = req.params.unwrap_or_else(|| json!({}));
            let Some(name) = params.get("name").and_then(Value::as_str) else {
                return (
                    StatusCode::OK,
                    Json(json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "error": {
                            "code": -32602,
                            "message": "Missing required parameter 'name'"
                        }
                    })),
                );
            };
            let arguments = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));

            let call_resp = dispatch_tool(&state, name, arguments).await;
            let result = if call_resp.ok {
                json!({
                    "content": call_resp.content.unwrap_or_default()
                })
            } else {
                json!({
                    "content": [{
                        "type": "text",
                        "text": call_resp.error.unwrap_or_else(|| "Unknown error".to_string())
                    }],
                    "isError": true
                })
            };

            (
                StatusCode::OK,
                Json(json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": result
                })),
            )
        }
        other => (
            StatusCode::OK,
            Json(json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": {
                    "code": -32601,
                    "message": format!("Method not found: {other}")
                }
            })),
        ),
    }
}

fn text_content(text: impl Into<String>) -> Value {
    json!({
        "type": "text",
        "text": text.into()
    })
}

fn json_text_content(value: &Value) -> Value {
    let formatted = serde_json::to_string_pretty(value).unwrap_or_else(|_| value.to_string());
    text_content(formatted)
}

fn image_png_content(base64_data: impl Into<String>) -> Value {
    json!({
        "type": "image",
        "data": base64_data.into(),
        "mimeType": "image/png"
    })
}

fn is_forbidden_tool(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    FORBIDDEN_TOOLS.iter().any(|f| *f == lower)
}

fn req_str<'a>(args: &'a Value, key: &str) -> Result<&'a str, String> {
    args.get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| format!("Missing required string argument '{key}'"))
}

fn req_u64(args: &Value, key: &str) -> Result<u64, String> {
    args.get(key)
        .and_then(Value::as_u64)
        .ok_or_else(|| format!("Missing required integer argument '{key}'"))
}

fn req_f64(args: &Value, key: &str) -> Result<f64, String> {
    args.get(key)
        .and_then(Value::as_f64)
        .ok_or_else(|| format!("Missing required number argument '{key}'"))
}

fn opt_str<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args.get(key).and_then(Value::as_str)
}

fn opt_u64(args: &Value, key: &str) -> Option<u64> {
    args.get(key).and_then(Value::as_u64)
}

fn opt_f64(args: &Value, key: &str) -> Option<f64> {
    args.get(key).and_then(Value::as_f64)
}

fn opt_bool(args: &Value, key: &str) -> Option<bool> {
    args.get(key).and_then(Value::as_bool)
}

fn resolve_audio_target_path(
    engine: &TimelineEngine,
    args: &Value,
) -> Result<(PathBuf, String, Option<u64>), String> {
    if let Some(asset_id) = opt_str(args, "asset_id") {
        let asset = engine
            .find_asset(asset_id)
            .ok_or_else(|| format!("Asset not found: {asset_id}"))?;
        return Ok((PathBuf::from(&asset.path), asset.id.clone(), None));
    }
    if let Some(clip_id) = opt_str(args, "clip_id") {
        let (_, clip) = engine
            .find_clip(clip_id)
            .ok_or_else(|| format!("Clip not found: {clip_id}"))?;
        let asset_id = clip
            .asset_id
            .as_deref()
            .ok_or_else(|| format!("Clip '{clip_id}' has no linked media asset"))?;
        let asset = engine
            .find_asset(asset_id)
            .ok_or_else(|| format!("Asset not found: {asset_id}"))?;
        return Ok((
            PathBuf::from(&asset.path),
            asset.id.clone(),
            Some(clip.source_in_ms),
        ));
    }
    Err("Provide either 'asset_id' or 'clip_id'".to_string())
}

fn build_mutating_command(
    engine: &TimelineEngine,
    tool: &str,
    args: &Value,
) -> Result<(Command, String), String> {
    match tool {
        "add_clip" => {
            let asset_id = req_str(args, "asset_id")?;
            let timeline_start_ms = req_u64(args, "timeline_start_ms")?;
            let asset = engine
                .find_asset(asset_id)
                .ok_or_else(|| format!("Asset not found: {asset_id}"))?;

            let preferred_track_type = match asset.media_type {
                MediaType::Audio => TrackType::Audio,
                MediaType::Video | MediaType::Image => TrackType::Video,
            };

            let track_id = if let Some(tid) = opt_str(args, "track_id") {
                tid.to_string()
            } else {
                engine
                    .project()
                    .tracks
                    .iter()
                    .find(|t| t.track_type == preferred_track_type && !t.locked)
                    .map(|t| t.id.clone())
                    .ok_or_else(|| {
                        format!("No unlocked {preferred_track_type:?} track available")
                    })?
            };

            let source_in_ms = opt_u64(args, "source_in_ms").unwrap_or(0);
            let default_out = if asset.duration_ms > 0 {
                asset.duration_ms
            } else {
                5000
            };
            let source_out_ms = opt_u64(args, "source_out_ms").unwrap_or(default_out);
            let name = opt_str(args, "name")
                .map(ToString::to_string)
                .unwrap_or_else(|| asset.name.clone());

            let mut clip = Clip::new_media(asset_id, &name, timeline_start_ms, source_out_ms);
            clip.source_in_ms = source_in_ms;
            clip.source_out_ms = source_out_ms;

            let summary = format!("Added clip '{name}' at {timeline_start_ms}ms");
            Ok((Command::AddClip { track_id, clip }, summary))
        }
        "move_clip" => {
            let clip_id = req_str(args, "clip_id")?.to_string();
            let new_start_ms = req_u64(args, "timeline_start_ms")?;
            let target_track_id = opt_str(args, "target_track_id").map(ToString::to_string);
            let summary = format!("Moved clip {clip_id} to {new_start_ms}ms");
            Ok((
                Command::MoveClip {
                    clip_id,
                    new_start_ms,
                    target_track_id,
                },
                summary,
            ))
        }
        "trim_clip" => {
            let clip_id = req_str(args, "clip_id")?.to_string();
            let new_timeline_start_ms = opt_u64(args, "timeline_start_ms");
            let new_source_in_ms = opt_u64(args, "source_in_ms");
            let new_source_out_ms = opt_u64(args, "source_out_ms");
            let summary = format!("Trimmed clip {clip_id}");
            Ok((
                Command::TrimClip {
                    clip_id,
                    new_timeline_start_ms,
                    new_source_in_ms,
                    new_source_out_ms,
                },
                summary,
            ))
        }
        "split_clip" => {
            let clip_id = req_str(args, "clip_id")?.to_string();
            let split_at_ms = req_u64(args, "split_at_ms")?;
            let summary = format!("Split clip {clip_id} at {split_at_ms}ms");
            Ok((
                Command::SplitClip {
                    clip_id,
                    split_at_ms,
                    right_clip_id: None,
                },
                summary,
            ))
        }
        "delete_clip" => {
            let clip_id = req_str(args, "clip_id")?.to_string();
            let summary = format!("Deleted clip {clip_id}");
            Ok((Command::DeleteClip { clip_id }, summary))
        }
        "set_clip_speed" => {
            let clip_id = req_str(args, "clip_id")?.to_string();
            let speed = req_f64(args, "speed")?;
            let summary = format!("Set clip {clip_id} speed to {speed}x");
            Ok((Command::SetClipSpeed { clip_id, speed }, summary))
        }
        "add_text_overlay" => {
            let content = req_str(args, "content")?.to_string();
            let timeline_start_ms = req_u64(args, "timeline_start_ms")?;
            let duration_ms = req_u64(args, "duration_ms")?;
            let track_id = opt_str(args, "track_id").map(ToString::to_string);

            let mut overlay = TextOverlay {
                content: content.clone(),
                ..TextOverlay::default()
            };
            if let Some(ff) = opt_str(args, "font_family") {
                overlay.font_family = ff.to_string();
            }
            if let Some(fs) = opt_f64(args, "font_size") {
                overlay.font_size = fs as f32;
            }
            if let Some(c) = opt_str(args, "color") {
                overlay.color = c.to_string();
            }
            if let Some(bg) = args.get("bg_color") {
                overlay.bg_color = bg.as_str().map(ToString::to_string);
            }
            if let Some(x) = opt_f64(args, "x") {
                overlay.x = x as f32;
            }
            if let Some(y) = opt_f64(args, "y") {
                overlay.y = y as f32;
            }
            if let Some(align) = opt_str(args, "align") {
                overlay.align = align.to_string();
            }

            let summary = format!(
                "Added text overlay '{}' at {timeline_start_ms}ms ({duration_ms}ms)",
                content.chars().take(32).collect::<String>()
            );
            Ok((
                Command::AddTextOverlay {
                    track_id,
                    clip_id: None,
                    name: None,
                    timeline_start_ms,
                    duration_ms,
                    text: overlay,
                },
                summary,
            ))
        }
        "update_text_overlay" => {
            let clip_id = req_str(args, "clip_id")?.to_string();
            let (_, existing_clip) = engine
                .find_clip(&clip_id)
                .ok_or_else(|| format!("Clip not found: {clip_id}"))?;
            let mut overlay = existing_clip
                .text
                .clone()
                .ok_or_else(|| format!("Clip '{clip_id}' is not a text overlay clip"))?;

            if let Some(content) = opt_str(args, "content") {
                overlay.content = content.to_string();
            }
            if let Some(ff) = opt_str(args, "font_family") {
                overlay.font_family = ff.to_string();
            }
            if let Some(fs) = opt_f64(args, "font_size") {
                overlay.font_size = fs as f32;
            }
            if let Some(c) = opt_str(args, "color") {
                overlay.color = c.to_string();
            }
            if let Some(bg) = args.get("bg_color") {
                if bg.is_null() {
                    overlay.bg_color = None;
                } else if let Some(s) = bg.as_str() {
                    overlay.bg_color = Some(s.to_string());
                }
            }
            if let Some(x) = opt_f64(args, "x") {
                overlay.x = x as f32;
            }
            if let Some(y) = opt_f64(args, "y") {
                overlay.y = y as f32;
            }
            if let Some(align) = opt_str(args, "align") {
                overlay.align = align.to_string();
            }

            let summary = format!("Updated text overlay on clip {clip_id}");
            Ok((
                Command::UpdateTextOverlay {
                    clip_id,
                    text: overlay,
                },
                summary,
            ))
        }
        "import_srt" => {
            let srt_content = req_str(args, "srt_content")?;
            let track_id = opt_str(args, "track_id").map(ToString::to_string);
            let offset_ms = opt_u64(args, "offset_ms").unwrap_or(0);
            let mut cues = parse_srt(srt_content).map_err(|e| e.to_string())?;
            if offset_ms > 0 {
                for cue in &mut cues {
                    cue.start_ms = cue.start_ms.saturating_add(offset_ms);
                    cue.end_ms = cue.end_ms.saturating_add(offset_ms);
                }
            }
            let count = cues.len();
            let summary = format!("Imported {count} SRT subtitle cues");
            Ok((
                Command::ImportSrtClips {
                    track_id,
                    cues,
                    style: None,
                },
                summary,
            ))
        }
        "set_clip_audio" => {
            let clip_id = req_str(args, "clip_id")?.to_string();
            let (_, existing_clip) = engine
                .find_clip(&clip_id)
                .ok_or_else(|| format!("Clip not found: {clip_id}"))?;
            let mut audio: AudioSettings = existing_clip.audio.clone();

            if let Some(vol) = opt_f64(args, "volume") {
                audio.volume = (vol as f32).clamp(0.0, 2.0);
            }
            if let Some(muted) = opt_bool(args, "muted") {
                audio.muted = muted;
            }
            if let Some(fi) = opt_u64(args, "fade_in_ms") {
                audio.fade_in_ms = fi;
            }
            if let Some(fo) = opt_u64(args, "fade_out_ms") {
                audio.fade_out_ms = fo;
            }

            let summary = format!("Updated audio settings on clip {clip_id}");
            Ok((Command::SetClipAudio { clip_id, audio }, summary))
        }
        "detach_audio" => {
            let clip_id = req_str(args, "clip_id")?.to_string();
            let target_audio_track_id = opt_str(args, "target_track_id").map(ToString::to_string);
            let summary = format!("Detached audio from clip {clip_id}");
            Ok((
                Command::DetachAudio {
                    clip_id,
                    target_audio_track_id,
                    new_clip_id: None,
                },
                summary,
            ))
        }
        "set_clip_transform" => {
            let clip_id = req_str(args, "clip_id")?.to_string();
            let (_, existing_clip) = engine
                .find_clip(&clip_id)
                .ok_or_else(|| format!("Clip not found: {clip_id}"))?;
            let mut transform = existing_clip.transform.clone();

            if let Some(x) = opt_f64(args, "x") {
                transform.x = x as f32;
            }
            if let Some(y) = opt_f64(args, "y") {
                transform.y = y as f32;
            }
            if let Some(sx) = opt_f64(args, "scale_x") {
                transform.scale_x = sx as f32;
            }
            if let Some(sy) = opt_f64(args, "scale_y") {
                transform.scale_y = sy as f32;
            }
            if let Some(rot) = opt_f64(args, "rotation") {
                transform.rotation = rot as f32;
            }
            if let Some(op) = opt_f64(args, "opacity") {
                transform.opacity = (op as f32).clamp(0.0, 1.0);
            }

            let summary = format!("Updated transform on clip {clip_id}");
            Ok((
                Command::SetClipTransform { clip_id, transform },
                summary,
            ))
        }
        "set_clip_color" => {
            let clip_id = req_str(args, "clip_id")?.to_string();
            let (_, existing_clip) = engine
                .find_clip(&clip_id)
                .ok_or_else(|| format!("Clip not found: {clip_id}"))?;
            let mut color = existing_clip.color.clone();

            if let Some(b) = opt_f64(args, "brightness") {
                color.brightness = (b as f32).clamp(-1.0, 1.0);
            }
            if let Some(c) = opt_f64(args, "contrast") {
                color.contrast = (c as f32).clamp(0.0, 3.0);
            }
            if let Some(s) = opt_f64(args, "saturation") {
                color.saturation = (s as f32).clamp(0.0, 3.0);
            }

            let summary = format!("Updated color grading on clip {clip_id}");
            Ok((Command::SetClipColor { clip_id, color }, summary))
        }
        "add_transition" => {
            let clip_id = req_str(args, "clip_id")?.to_string();
            let position = req_str(args, "position")?.to_string();
            if position != "in" && position != "out" {
                return Err(format!(
                    "Invalid transition position '{position}'; expected 'in' or 'out'"
                ));
            }
            let transition_type_val = args
                .get("transition_type")
                .cloned()
                .ok_or_else(|| "Missing required argument 'transition_type'".to_string())?;
            let transition_type: TransitionType = serde_json::from_value(transition_type_val)
                .map_err(|e| format!("Invalid transition_type: {e}"))?;
            let duration_ms = req_u64(args, "duration_ms")?;

            let summary = format!(
                "Added {transition_type:?} {position}-transition ({duration_ms}ms) on clip {clip_id}"
            );
            Ok((
                Command::AddTransition {
                    clip_id,
                    position,
                    transition_type,
                    duration_ms,
                },
                summary,
            ))
        }
        "remove_transition" => {
            let clip_id = req_str(args, "clip_id")?.to_string();
            let position = req_str(args, "position")?.to_string();
            if position != "in" && position != "out" {
                return Err(format!(
                    "Invalid transition position '{position}'; expected 'in' or 'out'"
                ));
            }
            let summary = format!("Removed {position}-transition from clip {clip_id}");
            Ok((Command::RemoveTransition { clip_id, position }, summary))
        }
        "set_keyframe" => {
            let clip_id = req_str(args, "clip_id")?.to_string();
            let prop_val = args
                .get("property")
                .cloned()
                .ok_or_else(|| "Missing required argument 'property'".to_string())?;
            let property: KeyframeProperty = serde_json::from_value(prop_val)
                .map_err(|e| format!("Invalid keyframe property: {e}"))?;
            let time_ms = req_u64(args, "time_ms")?;
            let value = req_f64(args, "value")? as f32;
            let easing: EasingType = match args.get("easing") {
                Some(v) if !v.is_null() => serde_json::from_value(v.clone())
                    .map_err(|e| format!("Invalid easing: {e}"))?,
                _ => EasingType::Linear,
            };

            let summary = format!(
                "Set keyframe {property:?}={value} at {time_ms}ms on clip {clip_id}"
            );
            Ok((
                Command::SetKeyframe {
                    clip_id,
                    keyframe: Keyframe {
                        time_ms,
                        property,
                        value,
                        easing,
                    },
                },
                summary,
            ))
        }
        "delete_keyframe" => {
            let clip_id = req_str(args, "clip_id")?.to_string();
            let prop_val = args
                .get("property")
                .cloned()
                .ok_or_else(|| "Missing required argument 'property'".to_string())?;
            let property: KeyframeProperty = serde_json::from_value(prop_val)
                .map_err(|e| format!("Invalid keyframe property: {e}"))?;
            let time_ms = req_u64(args, "time_ms")?;

            let summary = format!(
                "Deleted keyframe {property:?} at {time_ms}ms on clip {clip_id}"
            );
            Ok((
                Command::DeleteKeyframe {
                    clip_id,
                    property,
                    time_ms,
                },
                summary,
            ))
        }
        _ => Err(format!("Tool '{tool}' is not a supported mutating edit")),
    }
}

pub async fn dispatch_tool(
    state: &Arc<AppState>,
    tool: &str,
    args: Value,
) -> McpCallResponse {
    if is_forbidden_tool(tool) {
        let msg = format!(
            "Tool '{tool}' is strictly forbidden by Splice security policy (no export/render or disk deletion via MCP)."
        );
        state.record_activity(tool, &msg, false, false);
        return McpCallResponse::err(msg);
    }

    match tool {
        // -----------------------------------------------------------------
        // Inspection
        // -----------------------------------------------------------------
        "get_project_info" => {
            let info = {
                let Ok(engine) = state.engine.lock() else {
                    return McpCallResponse::err("Timeline engine lock poisoned");
                };
                let p = engine.project();
                let clip_count: usize = p.tracks.iter().map(|t| t.clips.len()).sum();
                json!({
                    "version": p.version,
                    "name": p.name,
                    "settings": p.settings,
                    "totalDurationMs": p.total_duration_ms(),
                    "playheadMs": p.playhead_ms,
                    "assetCount": p.assets.len(),
                    "trackCount": p.tracks.len(),
                    "clipCount": clip_count,
                    "canUndo": engine.can_undo(),
                    "canRedo": engine.can_redo()
                })
            };
            McpCallResponse::ok_content(vec![json_text_content(&info)])
        }

        "get_timeline_state" => {
            let include_waveforms = opt_bool(&args, "include_waveforms").unwrap_or(false);
            let payload = {
                let Ok(engine) = state.engine.lock() else {
                    return McpCallResponse::err("Timeline engine lock poisoned");
                };
                let mut project = engine.project().clone();
                if !include_waveforms {
                    for asset in &mut project.assets {
                        asset.waveform_peaks.clear();
                    }
                }
                json!({
                    "project": project,
                    "totalDurationMs": engine.total_duration_ms(),
                    "history": {
                        "canUndo": engine.can_undo(),
                        "canRedo": engine.can_redo(),
                        "undoCount": engine.undo_len(),
                        "redoCount": engine.redo_len()
                    }
                })
            };
            McpCallResponse::ok_content(vec![json_text_content(&payload)])
        }

        "import_media" => {
            let path = match req_str(&args, "path") {
                Ok(p) => p.to_string(),
                Err(e) => return McpCallResponse::err(e),
            };
            let name_override = opt_str(&args, "name").map(ToString::to_string);
            match import_media_internal(state, path, name_override).await {
                Ok(asset) => {
                    let summary = format!("Imported media '{}' ({})", asset.name, asset.id);
                    state.record_activity(tool, &summary, true, true);
                    let mut compact = asset.clone();
                    compact.waveform_peaks.clear();
                    McpCallResponse::ok_content(vec![json_text_content(&json!({
                        "summary": summary,
                        "asset": compact
                    }))])
                }
                Err(err) => {
                    state.record_activity(tool, &err, false, true);
                    McpCallResponse::err(err)
                }
            }
        }

        // -----------------------------------------------------------------
        // AI Visual & Audio Preview (NO EXPORT!)
        // -----------------------------------------------------------------
        "get_preview_frame" => {
            let timestamp_ms = match req_u64(&args, "timestamp_ms") {
                Ok(ts) => ts,
                Err(e) => return McpCallResponse::err(e),
            };
            let max_width = opt_u64(&args, "max_width").unwrap_or(960).clamp(64, 1920) as u32;
            let request_id = uuid::Uuid::new_v4().to_string();

            let rx = state.register_capture(request_id.clone());
            state.events.emit_capture_frame(&CaptureFrameRequest {
                request_id: request_id.clone(),
                timestamp_ms,
                max_width,
            });

            match tokio::time::timeout(CAPTURE_TIMEOUT, rx).await {
                Ok(Ok(Ok(frame))) => {
                    let meta = json!({
                        "timestampMs": timestamp_ms,
                        "width": frame.width,
                        "height": frame.height
                    });
                    state.record_activity(
                        tool,
                        format!("Captured preview frame at {timestamp_ms}ms ({}x{})", frame.width, frame.height),
                        true,
                        false,
                    );
                    McpCallResponse::ok_content(vec![
                        image_png_content(frame.image_base64),
                        json_text_content(&meta),
                    ])
                }
                Ok(Ok(Err(err))) => {
                    state.record_activity(tool, &err, false, false);
                    McpCallResponse::err(format!("Preview frame capture failed: {err}"))
                }
                Ok(Err(_)) => {
                    state.remove_pending_capture(&request_id);
                    McpCallResponse::err("Preview frame capture channel closed unexpectedly")
                }
                Err(_) => {
                    state.remove_pending_capture(&request_id);
                    McpCallResponse::err(
                        "Timed out waiting for Splice UI preview compositor (10s). Ensure the Splice window is open.",
                    )
                }
            }
        }

        "get_timeline_storyboard" => {
            let start_ms = match req_u64(&args, "start_ms") {
                Ok(v) => v,
                Err(e) => return McpCallResponse::err(e),
            };
            let end_ms = match req_u64(&args, "end_ms") {
                Ok(v) => v,
                Err(e) => return McpCallResponse::err(e),
            };
            if end_ms < start_ms {
                return McpCallResponse::err("end_ms must be greater than or equal to start_ms");
            }
            let count = opt_u64(&args, "count").unwrap_or(6).clamp(1, 24) as u32;
            let tile_width = opt_u64(&args, "tile_width").unwrap_or(320).clamp(64, 960) as u32;
            let request_id = uuid::Uuid::new_v4().to_string();

            let timestamps: Vec<u64> = if count == 1 {
                vec![start_ms]
            } else {
                let span = end_ms - start_ms;
                (0..count)
                    .map(|i| start_ms + (span * u64::from(i)) / u64::from(count - 1))
                    .collect()
            };

            let rx = state.register_capture(request_id.clone());
            state
                .events
                .emit_capture_storyboard(&CaptureStoryboardRequest {
                    request_id: request_id.clone(),
                    start_ms,
                    end_ms,
                    count,
                    tile_width,
                });

            match tokio::time::timeout(CAPTURE_TIMEOUT, rx).await {
                Ok(Ok(Ok(frame))) => {
                    let meta = json!({
                        "startMs": start_ms,
                        "endMs": end_ms,
                        "count": count,
                        "tileWidth": tile_width,
                        "width": frame.width,
                        "height": frame.height,
                        "timestampsMs": timestamps
                    });
                    state.record_activity(
                        tool,
                        format!("Captured {count}-frame storyboard ({start_ms}ms..{end_ms}ms)"),
                        true,
                        false,
                    );
                    McpCallResponse::ok_content(vec![
                        image_png_content(frame.image_base64),
                        json_text_content(&meta),
                    ])
                }
                Ok(Ok(Err(err))) => {
                    state.record_activity(tool, &err, false, false);
                    McpCallResponse::err(format!("Storyboard capture failed: {err}"))
                }
                Ok(Err(_)) => {
                    state.remove_pending_capture(&request_id);
                    McpCallResponse::err("Storyboard capture channel closed unexpectedly")
                }
                Err(_) => {
                    state.remove_pending_capture(&request_id);
                    McpCallResponse::err(
                        "Timed out waiting for Splice UI storyboard capture (10s). Ensure the Splice window is open.",
                    )
                }
            }
        }

        "detect_silence" => {
            let target = {
                let Ok(engine) = state.engine.lock() else {
                    return McpCallResponse::err("Timeline engine lock poisoned");
                };
                resolve_audio_target_path(&engine, &args)
            };
            let (path, asset_id, _) = match target {
                Ok(t) => t,
                Err(e) => return McpCallResponse::err(e),
            };
            let threshold_db = opt_f64(&args, "threshold_db").unwrap_or(-35.0) as f32;
            let min_duration_ms = opt_u64(&args, "min_duration_ms").unwrap_or(500);

            let res = tokio::task::spawn_blocking(move || {
                detect_silence(&path, threshold_db, min_duration_ms)
            })
            .await;

            match res {
                Ok(Ok(segments)) => {
                    let payload = json!({
                        "assetId": asset_id,
                        "thresholdDb": threshold_db,
                        "minDurationMs": min_duration_ms,
                        "segments": segments
                    });
                    McpCallResponse::ok_content(vec![json_text_content(&payload)])
                }
                Ok(Err(e)) => McpCallResponse::err(e.to_string()),
                Err(e) => McpCallResponse::err(format!("Background silence detect failed: {e}")),
            }
        }

        "get_audio_levels" => {
            let start_ms = match req_u64(&args, "start_ms") {
                Ok(v) => v,
                Err(e) => return McpCallResponse::err(e),
            };
            let end_ms = match req_u64(&args, "end_ms") {
                Ok(v) => v,
                Err(e) => return McpCallResponse::err(e),
            };
            let buckets = opt_u64(&args, "buckets").unwrap_or(32).clamp(1, 512) as usize;

            let target = {
                let Ok(engine) = state.engine.lock() else {
                    return McpCallResponse::err("Timeline engine lock poisoned");
                };
                resolve_audio_target_path(&engine, &args)
            };
            let (path, asset_id, _) = match target {
                Ok(t) => t,
                Err(e) => return McpCallResponse::err(e),
            };

            let res = tokio::task::spawn_blocking(move || {
                compute_audio_levels(&path, start_ms, end_ms, buckets)
            })
            .await;

            match res {
                Ok(Ok(levels)) => {
                    let payload = json!({
                        "assetId": asset_id,
                        "startMs": start_ms,
                        "endMs": end_ms,
                        "buckets": levels
                    });
                    McpCallResponse::ok_content(vec![json_text_content(&payload)])
                }
                Ok(Err(e)) => McpCallResponse::err(e.to_string()),
                Err(e) => McpCallResponse::err(format!("Background audio levels failed: {e}")),
            }
        }

        // -----------------------------------------------------------------
        // Text Export (subtitle text only, never video export)
        // -----------------------------------------------------------------
        "export_srt" => {
            let track_id = opt_str(&args, "track_id");
            let srt = {
                let Ok(engine) = state.engine.lock() else {
                    return McpCallResponse::err("Timeline engine lock poisoned");
                };
                export_project_srt(engine.project(), track_id)
            };
            McpCallResponse::ok_content(vec![text_content(srt)])
        }

        // -----------------------------------------------------------------
        // Batch Atomic Edit
        // -----------------------------------------------------------------
        "batch_edit" => {
            let Some(ops) = args.get("operations").and_then(Value::as_array) else {
                return McpCallResponse::err("Missing required array argument 'operations'");
            };
            if ops.is_empty() {
                return McpCallResponse::err("'operations' must contain at least one operation");
            }

            let exec_result = {
                let Ok(mut engine) = state.engine.lock() else {
                    return McpCallResponse::err("Timeline engine lock poisoned");
                };

                let mut commands = Vec::with_capacity(ops.len());
                for (idx, op) in ops.iter().enumerate() {
                    let Some(op_tool) = op.get("tool").and_then(Value::as_str) else {
                        return McpCallResponse::err(format!(
                            "Operation at index {idx} is missing string field 'tool'"
                        ));
                    };
                    if is_forbidden_tool(op_tool) {
                        return McpCallResponse::err(format!(
                            "Operation '{op_tool}' is forbidden by Splice security policy"
                        ));
                    }
                    let op_args = op.get("arguments").cloned().unwrap_or_else(|| json!({}));
                    match build_mutating_command(&engine, op_tool, &op_args) {
                        Ok((cmd, _)) => commands.push(cmd),
                        Err(e) => {
                            return McpCallResponse::err(format!(
                                "Operation #{idx} ('{op_tool}') invalid: {e}"
                            ));
                        }
                    }
                }

                let count = commands.len();
                match engine.execute(Command::Batch(commands)) {
                    Ok(res) => Ok((res, engine.project().clone(), count)),
                    Err(e) => Err(e.to_string()),
                }
            };

            match exec_result {
                Ok((res, project, count)) => {
                    let summary = format!("Executed batch_edit ({count} operations)");
                    state.events.emit_state_updated(&project);
                    state.record_activity(tool, &summary, true, true);
                    McpCallResponse::ok_content(vec![json_text_content(&json!({
                        "summary": summary,
                        "description": res.description,
                        "createdIds": res.created_ids
                    }))])
                }
                Err(err) => {
                    state.record_activity(tool, &err, false, true);
                    McpCallResponse::err(err)
                }
            }
        }

        // -----------------------------------------------------------------
        // Single Mutating Timeline / Text / Audio Tools
        // -----------------------------------------------------------------
        "add_clip"
        | "move_clip"
        | "trim_clip"
        | "split_clip"
        | "delete_clip"
        | "set_clip_speed"
        | "add_text_overlay"
        | "update_text_overlay"
        | "import_srt"
        | "set_clip_audio"
        | "detach_audio"
        | "set_clip_transform"
        | "set_clip_color"
        | "add_transition"
        | "remove_transition"
        | "set_keyframe"
        | "delete_keyframe" => {
            let exec_result = {
                let Ok(mut engine) = state.engine.lock() else {
                    return McpCallResponse::err("Timeline engine lock poisoned");
                };
                match build_mutating_command(&engine, tool, &args) {
                    Ok((cmd, summary)) => match engine.execute(cmd) {
                        Ok(res) => Ok((res, summary, engine.project().clone())),
                        Err(e) => Err(e.to_string()),
                    },
                    Err(e) => Err(e),
                }
            };

            match exec_result {
                Ok((res, summary, project)) => {
                    state.events.emit_state_updated(&project);
                    state.record_activity(tool, &summary, true, true);
                    McpCallResponse::ok_content(vec![json_text_content(&json!({
                        "summary": summary,
                        "description": res.description,
                        "createdIds": res.created_ids
                    }))])
                }
                Err(err) => {
                    state.record_activity(tool, &err, false, true);
                    McpCallResponse::err(err)
                }
            }
        }

        // -----------------------------------------------------------------
        // History & Playhead
        // -----------------------------------------------------------------
        "undo" => {
            let res = {
                let Ok(mut engine) = state.engine.lock() else {
                    return McpCallResponse::err("Timeline engine lock poisoned");
                };
                engine.undo().map(|_| {
                    (
                        engine.project().clone(),
                        engine.can_undo(),
                        engine.can_redo(),
                    )
                })
            };
            match res {
                Ok((project, can_undo, can_redo)) => {
                    let summary = "Undid last timeline edit";
                    state.events.emit_state_updated(&project);
                    state.record_activity(tool, summary, true, true);
                    McpCallResponse::ok_content(vec![json_text_content(&json!({
                        "summary": summary,
                        "canUndo": can_undo,
                        "canRedo": can_redo
                    }))])
                }
                Err(e) => {
                    let msg = e.to_string();
                    state.record_activity(tool, &msg, false, true);
                    McpCallResponse::err(msg)
                }
            }
        }

        "redo" => {
            let res = {
                let Ok(mut engine) = state.engine.lock() else {
                    return McpCallResponse::err("Timeline engine lock poisoned");
                };
                engine.redo().map(|_| {
                    (
                        engine.project().clone(),
                        engine.can_undo(),
                        engine.can_redo(),
                    )
                })
            };
            match res {
                Ok((project, can_undo, can_redo)) => {
                    let summary = "Redid timeline edit";
                    state.events.emit_state_updated(&project);
                    state.record_activity(tool, summary, true, true);
                    McpCallResponse::ok_content(vec![json_text_content(&json!({
                        "summary": summary,
                        "canUndo": can_undo,
                        "canRedo": can_redo
                    }))])
                }
                Err(e) => {
                    let msg = e.to_string();
                    state.record_activity(tool, &msg, false, true);
                    McpCallResponse::err(msg)
                }
            }
        }

        "seek_playhead" => {
            let timestamp_ms = match req_u64(&args, "timestamp_ms") {
                Ok(v) => v,
                Err(e) => return McpCallResponse::err(e),
            };
            let project = {
                let Ok(mut engine) = state.engine.lock() else {
                    return McpCallResponse::err("Timeline engine lock poisoned");
                };
                if let Err(e) = engine.execute(Command::SetPlayhead {
                    position_ms: timestamp_ms,
                }) {
                    return McpCallResponse::err(e.to_string());
                }
                engine.project().clone()
            };
            let summary = format!("Moved playhead to {timestamp_ms}ms");
            state.events.emit_seek_playhead(timestamp_ms);
            state.events.emit_state_updated(&project);
            state.record_activity(tool, &summary, true, false);
            McpCallResponse::ok_content(vec![json_text_content(&json!({
                "summary": summary,
                "playheadMs": timestamp_ms
            }))])
        }

        other => {
            let msg = format!("Unknown MCP tool: '{other}'");
            state.record_activity(other, &msg, false, false);
            McpCallResponse::err(msg)
        }
    }
}

/// Tool definitions exposed on direct Streamable HTTP `POST /mcp` (`tools/list`).
/// Strictly matches `splice-mcp`'s Milestone 1 & 2 catalog with ZERO export/delete tools.
pub fn tool_definitions() -> Vec<Value> {
    vec![
        json!({
            "name": "get_project_info",
            "description": "Get high-level metadata about the currently open Splice project.",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false }
        }),
        json!({
            "name": "get_timeline_state",
            "description": "Get full timeline state including tracks, clips, text overlays, audio settings, assets, playhead, and history.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "include_waveforms": { "type": "boolean", "default": false }
                },
                "additionalProperties": false
            }
        }),
        json!({
            "name": "import_media",
            "description": "Import a local video, audio, or image file into the Splice media library.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": { "type": "string" },
                    "name": { "type": "string" }
                },
                "required": ["path"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "get_preview_frame",
            "description": "Capture the live composited preview frame at timestamp_ms as inline PNG ImageContent (no disk export).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "timestamp_ms": { "type": "integer", "minimum": 0 },
                    "max_width": { "type": "integer", "minimum": 64, "maximum": 1920, "default": 960 }
                },
                "required": ["timestamp_ms"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "get_timeline_storyboard",
            "description": "Capture a labeled multi-frame storyboard PNG grid across a timeline range (no disk export).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "start_ms": { "type": "integer", "minimum": 0 },
                    "end_ms": { "type": "integer", "minimum": 0 },
                    "count": { "type": "integer", "minimum": 1, "maximum": 24, "default": 6 },
                    "tile_width": { "type": "integer", "minimum": 64, "maximum": 960, "default": 320 }
                },
                "required": ["start_ms", "end_ms"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "detect_silence",
            "description": "Detect silent audio segments in an asset or clip using FFmpeg silencedetect.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "asset_id": { "type": "string" },
                    "clip_id": { "type": "string" },
                    "threshold_db": { "type": "number", "default": -35 },
                    "min_duration_ms": { "type": "integer", "minimum": 50, "default": 500 }
                },
                "additionalProperties": false
            }
        }),
        json!({
            "name": "get_audio_levels",
            "description": "Compute RMS and peak dB audio levels across time buckets for an asset or clip.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "asset_id": { "type": "string" },
                    "clip_id": { "type": "string" },
                    "start_ms": { "type": "integer", "minimum": 0 },
                    "end_ms": { "type": "integer", "minimum": 0 },
                    "buckets": { "type": "integer", "minimum": 1, "maximum": 512, "default": 32 }
                },
                "required": ["start_ms", "end_ms"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "add_clip",
            "description": "Add a media clip referencing an imported asset onto a timeline track.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "track_id": { "type": "string" },
                    "asset_id": { "type": "string" },
                    "timeline_start_ms": { "type": "integer", "minimum": 0 },
                    "source_in_ms": { "type": "integer", "minimum": 0 },
                    "source_out_ms": { "type": "integer", "minimum": 1 },
                    "name": { "type": "string" }
                },
                "required": ["asset_id", "timeline_start_ms"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "move_clip",
            "description": "Move an existing clip to a new timeline position or track.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "clip_id": { "type": "string" },
                    "timeline_start_ms": { "type": "integer", "minimum": 0 },
                    "target_track_id": { "type": "string" }
                },
                "required": ["clip_id", "timeline_start_ms"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "trim_clip",
            "description": "Trim a clip's source in/out points and optional timeline start.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "clip_id": { "type": "string" },
                    "source_in_ms": { "type": "integer", "minimum": 0 },
                    "source_out_ms": { "type": "integer", "minimum": 1 },
                    "timeline_start_ms": { "type": "integer", "minimum": 0 }
                },
                "required": ["clip_id"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "split_clip",
            "description": "Split a clip into two adjacent clips at split_at_ms.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "clip_id": { "type": "string" },
                    "split_at_ms": { "type": "integer", "minimum": 0 }
                },
                "required": ["clip_id", "split_at_ms"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "delete_clip",
            "description": "Remove a clip from the timeline (non-destructive, never deletes files on disk).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "clip_id": { "type": "string" }
                },
                "required": ["clip_id"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "set_clip_speed",
            "description": "Set playback speed multiplier for a clip.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "clip_id": { "type": "string" },
                    "speed": { "type": "number", "exclusiveMinimum": 0, "maximum": 16 }
                },
                "required": ["clip_id", "speed"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "batch_edit",
            "description": "Execute multiple timeline edit operations atomically as one undoable transaction.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "operations": {
                        "type": "array",
                        "minItems": 1,
                        "items": {
                            "type": "object",
                            "properties": {
                                "tool": { "type": "string" },
                                "arguments": { "type": "object" }
                            },
                            "required": ["tool", "arguments"]
                        }
                    }
                },
                "required": ["operations"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "add_text_overlay",
            "description": "Add a styled text or subtitle overlay clip onto a text track.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "track_id": { "type": "string" },
                    "content": { "type": "string" },
                    "timeline_start_ms": { "type": "integer", "minimum": 0 },
                    "duration_ms": { "type": "integer", "minimum": 1 },
                    "font_family": { "type": "string" },
                    "font_size": { "type": "number" },
                    "color": { "type": "string" },
                    "bg_color": { "type": "string" },
                    "x": { "type": "number" },
                    "y": { "type": "number" },
                    "align": { "type": "string", "enum": ["left", "center", "right"] }
                },
                "required": ["content", "timeline_start_ms", "duration_ms"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "update_text_overlay",
            "description": "Update text content or style of an existing text overlay clip.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "clip_id": { "type": "string" },
                    "content": { "type": "string" },
                    "font_family": { "type": "string" },
                    "font_size": { "type": "number" },
                    "color": { "type": "string" },
                    "bg_color": { "type": ["string", "null"] },
                    "x": { "type": "number" },
                    "y": { "type": "number" },
                    "align": { "type": "string", "enum": ["left", "center", "right"] }
                },
                "required": ["clip_id"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "import_srt",
            "description": "Parse SRT subtitle text and insert timed text overlay clips onto a text track.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "srt_content": { "type": "string" },
                    "track_id": { "type": "string" },
                    "offset_ms": { "type": "integer", "minimum": 0, "default": 0 }
                },
                "required": ["srt_content"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "export_srt",
            "description": "Generate SRT subtitle text from text/subtitle tracks (text only, no video export).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "track_id": { "type": "string" }
                },
                "additionalProperties": false
            }
        }),
        json!({
            "name": "set_clip_audio",
            "description": "Update a clip's audio volume, mute state, fade-in, and fade-out.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "clip_id": { "type": "string" },
                    "volume": { "type": "number", "minimum": 0, "maximum": 2.0 },
                    "muted": { "type": "boolean" },
                    "fade_in_ms": { "type": "integer", "minimum": 0 },
                    "fade_out_ms": { "type": "integer", "minimum": 0 }
                },
                "required": ["clip_id"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "detach_audio",
            "description": "Detach audio from a video clip onto an audio track and mute the video clip's audio.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "clip_id": { "type": "string" },
                    "target_track_id": { "type": "string" }
                },
                "required": ["clip_id"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "undo",
            "description": "Undo the most recent timeline edit operation.",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false }
        }),
        json!({
            "name": "redo",
            "description": "Redo the most recently undone timeline edit operation.",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false }
        }),
        json!({
            "name": "seek_playhead",
            "description": "Move the timeline playhead to a specific timestamp in milliseconds.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "timestamp_ms": { "type": "integer", "minimum": 0 }
                },
                "required": ["timestamp_ms"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "set_clip_transform",
            "description": "Update a clip's spatial transform (position x/y, scale_x/scale_y, rotation degrees, opacity 0..1).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "clip_id": { "type": "string" },
                    "x": { "type": "number" },
                    "y": { "type": "number" },
                    "scale_x": { "type": "number", "minimum": 0.01, "maximum": 10.0 },
                    "scale_y": { "type": "number", "minimum": 0.01, "maximum": 10.0 },
                    "rotation": { "type": "number" },
                    "opacity": { "type": "number", "minimum": 0.0, "maximum": 1.0 }
                },
                "required": ["clip_id"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "set_clip_color",
            "description": "Adjust a clip's color grading (brightness -1..1, contrast 0..3, saturation 0..3).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "clip_id": { "type": "string" },
                    "brightness": { "type": "number", "minimum": -1.0, "maximum": 1.0 },
                    "contrast": { "type": "number", "minimum": 0.0, "maximum": 3.0 },
                    "saturation": { "type": "number", "minimum": 0.0, "maximum": 3.0 }
                },
                "required": ["clip_id"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "add_transition",
            "description": "Add an in or out transition effect to a clip.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "clip_id": { "type": "string" },
                    "position": { "type": "string", "enum": ["in", "out"] },
                    "transition_type": {
                        "type": "string",
                        "enum": ["crossfade", "dissolve", "wipeLeft", "wipeRight", "slideLeft", "slideRight"]
                    },
                    "duration_ms": { "type": "integer", "minimum": 1 }
                },
                "required": ["clip_id", "position", "transition_type", "duration_ms"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "remove_transition",
            "description": "Remove an in or out transition from a clip.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "clip_id": { "type": "string" },
                    "position": { "type": "string", "enum": ["in", "out"] }
                },
                "required": ["clip_id", "position"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "set_keyframe",
            "description": "Insert or update a clip-local keyframe for a transform, color, or volume property.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "clip_id": { "type": "string" },
                    "property": {
                        "type": "string",
                        "enum": ["x", "y", "scaleX", "scaleY", "rotation", "opacity", "brightness", "contrast", "saturation", "volume"]
                    },
                    "time_ms": { "type": "integer", "minimum": 0 },
                    "value": { "type": "number" },
                    "easing": {
                        "type": "string",
                        "enum": ["linear", "easeIn", "easeOut", "easeInOut"],
                        "default": "linear"
                    }
                },
                "required": ["clip_id", "property", "time_ms", "value"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "delete_keyframe",
            "description": "Delete a keyframe on a clip at a specific property and clip-local time_ms.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "clip_id": { "type": "string" },
                    "property": {
                        "type": "string",
                        "enum": ["x", "y", "scaleX", "scaleY", "rotation", "opacity", "brightness", "contrast", "saturation", "volume"]
                    },
                    "time_ms": { "type": "integer", "minimum": 0 }
                },
                "required": ["clip_id", "property", "time_ms"],
                "additionalProperties": false
            }
        }),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::Request;
    use http_body_util::BodyExt;
    use splice_core::MediaAsset;
    use tower::ServiceExt;

    use crate::state::{AiActivityEntry, EventSink, FrameCaptureResponse, DEFAULT_MCP_PORT};

    async fn post_json(router: &Router, uri: &str, body: Value) -> (StatusCode, Value) {
        let req = Request::builder()
            .method("POST")
            .uri(uri)
            .header("content-type", "application/json")
            .body(Body::from(body.to_string()))
            .unwrap();
        let resp = router.clone().oneshot(req).await.unwrap();
        let status = resp.status();
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let parsed: Value = serde_json::from_slice(&bytes).unwrap();
        (status, parsed)
    }

    async fn get_json(router: &Router, uri: &str) -> (StatusCode, Value) {
        let req = Request::builder()
            .method("GET")
            .uri(uri)
            .body(Body::empty())
            .unwrap();
        let resp = router.clone().oneshot(req).await.unwrap();
        let status = resp.status();
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let parsed: Value = serde_json::from_slice(&bytes).unwrap();
        (status, parsed)
    }

    fn seed_video_asset(state: &AppState) -> String {
        let asset = MediaAsset {
            id: "asset-video-1".to_string(),
            name: "intro.mp4".to_string(),
            path: "C:/media/intro.mp4".to_string(),
            proxy_path: None,
            media_type: MediaType::Video,
            duration_ms: 10_000,
            width: Some(1920),
            height: Some(1080),
            fps: Some(30.0),
            has_audio: true,
            waveform_peaks: vec![0.1, 0.5, 0.8],
        };
        let mut engine = state.engine.lock().unwrap();
        engine.execute(Command::AddAsset { asset }).unwrap();
        "asset-video-1".to_string()
    }

    #[tokio::test]
    async fn health_endpoint_returns_ok() {
        let state = AppState::new_for_test();
        let router = build_router(state);

        let (status, body) = get_json(&router, "/api/health").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["status"], "ok");
        assert_eq!(body["app"], "splice");
        assert_eq!(body["port"], DEFAULT_MCP_PORT);
    }

    #[tokio::test]
    async fn timeline_edit_lifecycle_via_mcp_call() {
        let state = AppState::new_for_test();
        let asset_id = seed_video_asset(&state);
        let router = build_router(state.clone());

        // 1. get_timeline_state
        let (status, res) = post_json(
            &router,
            "/api/mcp/call",
            json!({ "tool": "get_timeline_state", "arguments": {} }),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(res["ok"], true);
        let state_text = res["content"][0]["text"].as_str().unwrap();
        let state_json: Value = serde_json::from_str(state_text).unwrap();
        assert_eq!(state_json["project"]["assets"].as_array().unwrap().len(), 1);
        assert!(state_json["project"]["assets"][0]["waveformPeaks"]
            .as_array()
            .unwrap()
            .is_empty());

        // 2. add_clip
        let (_, add_res) = post_json(
            &router,
            "/api/mcp/call",
            json!({
                "tool": "add_clip",
                "arguments": {
                    "asset_id": asset_id,
                    "timeline_start_ms": 0
                }
            }),
        )
        .await;
        assert_eq!(add_res["ok"], true);
        let add_payload: Value =
            serde_json::from_str(add_res["content"][0]["text"].as_str().unwrap()).unwrap();
        let clip_id = add_payload["createdIds"][0].as_str().unwrap().to_string();

        // 3. split_clip at 4000ms
        let (_, split_res) = post_json(
            &router,
            "/api/mcp/call",
            json!({
                "tool": "split_clip",
                "arguments": {
                    "clip_id": clip_id,
                    "split_at_ms": 4000
                }
            }),
        )
        .await;
        assert_eq!(split_res["ok"], true);

        {
            let engine = state.engine.lock().unwrap();
            let video_track = engine
                .project()
                .tracks
                .iter()
                .find(|t| t.track_type == TrackType::Video)
                .unwrap();
            assert_eq!(video_track.clips.len(), 2);
        }

        // 4. add_text_overlay
        let (_, text_res) = post_json(
            &router,
            "/api/mcp/call",
            json!({
                "tool": "add_text_overlay",
                "arguments": {
                    "content": "Welcome to Splice",
                    "timeline_start_ms": 500,
                    "duration_ms": 2500,
                    "font_size": 56,
                    "color": "#38bdf8"
                }
            }),
        )
        .await;
        assert_eq!(text_res["ok"], true);

        // Export SRT should include the overlay
        let (_, srt_res) = post_json(
            &router,
            "/api/mcp/call",
            json!({ "tool": "export_srt", "arguments": {} }),
        )
        .await;
        assert_eq!(srt_res["ok"], true);
        let srt_text = srt_res["content"][0]["text"].as_str().unwrap();
        assert!(srt_text.contains("Welcome to Splice"));

        // 5. undo removes the text overlay
        let (_, undo_res) = post_json(
            &router,
            "/api/mcp/call",
            json!({ "tool": "undo", "arguments": {} }),
        )
        .await;
        assert_eq!(undo_res["ok"], true);

        {
            let engine = state.engine.lock().unwrap();
            let text_track = engine
                .project()
                .tracks
                .iter()
                .find(|t| t.track_type == TrackType::Text)
                .unwrap();
            assert!(text_track.clips.is_empty());
        }

        // Activity log recorded all mutations
        let activity = state.ai_activity.lock().unwrap();
        assert!(activity.len() >= 4);
    }

    #[tokio::test]
    async fn rejects_forbidden_and_unknown_tools() {
        let state = AppState::new_for_test();
        let router = build_router(state);

        for forbidden in [
            "export_video",
            "start_export",
            "cancel_export",
            "render",
            "render_video",
            "delete_file",
            "unknown_tool",
        ] {
            let (status, res) = post_json(
                &router,
                "/api/mcp/call",
                json!({ "tool": forbidden, "arguments": {} }),
            )
            .await;
            assert_eq!(status, StatusCode::OK);
            assert_eq!(res["ok"], false, "Tool '{forbidden}' must be rejected");
            assert!(res["error"].as_str().is_some());
        }

        // Also verify tools/list over /mcp has 29 tools and zero export/delete tools
        let (status, rpc) = post_json(
            &router,
            "/mcp",
            json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/list"
            }),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let tools = rpc["result"]["tools"].as_array().unwrap();
        assert_eq!(tools.len(), 29);
        for t in tools {
            let name = t["name"].as_str().unwrap();
            assert!(!is_forbidden_tool(name), "Forbidden tool leaked: {name}");
        }
    }

    #[tokio::test]
    async fn direct_mcp_jsonrpc_initialize_and_tool_call() {
        let state = AppState::new_for_test();
        let router = build_router(state);

        let (status, init) = post_json(
            &router,
            "/mcp",
            json!({
                "jsonrpc": "2.0",
                "id": "init-1",
                "method": "initialize",
                "params": {}
            }),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(init["result"]["protocolVersion"], MCP_PROTOCOL_VERSION);

        let (status, call) = post_json(
            &router,
            "/mcp",
            json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": {
                    "name": "get_project_info",
                    "arguments": {}
                }
            }),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert!(call["result"]["isError"].is_null());
        let text = call["result"]["content"][0]["text"].as_str().unwrap();
        assert!(text.contains("Untitled Project"));
    }

    struct AutoRespondingCaptureSink {
        state_holder: std::sync::Mutex<Option<Arc<AppState>>>,
    }

    impl EventSink for AutoRespondingCaptureSink {
        fn emit_state_updated(&self, _project: &splice_core::Project) {}
        fn emit_ai_activity(&self, _entry: &AiActivityEntry) {}
        fn emit_seek_playhead(&self, _timestamp_ms: u64) {}

        fn emit_capture_frame(&self, req: &CaptureFrameRequest) {
            if let Some(state) = self.state_holder.lock().unwrap().as_ref() {
                let _ = state.resolve_capture(FrameCaptureResponse {
                    request_id: req.request_id.clone(),
                    image_base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB".to_string(),
                    width: req.max_width,
                    height: 540,
                    error: None,
                });
            }
        }

        fn emit_capture_storyboard(&self, req: &CaptureStoryboardRequest) {
            if let Some(state) = self.state_holder.lock().unwrap().as_ref() {
                let _ = state.resolve_capture(FrameCaptureResponse {
                    request_id: req.request_id.clone(),
                    image_base64: "iVBORw0KGgoAAAANSUhEUgAAAAIAAAAC".to_string(),
                    width: req.tile_width * 3,
                    height: 360,
                    error: None,
                });
            }
        }

        fn emit_export_progress(&self, _progress: &crate::state::ExportProgress) {}
    }

    #[tokio::test]
    async fn capture_frame_and_storyboard_return_image_content() {
        let sink = Arc::new(AutoRespondingCaptureSink {
            state_holder: std::sync::Mutex::new(None),
        });
        let state = Arc::new(AppState::new(DEFAULT_MCP_PORT, sink.clone()));
        *sink.state_holder.lock().unwrap() = Some(state.clone());

        let router = build_router(state);

        let (_, frame_res) = post_json(
            &router,
            "/api/mcp/call",
            json!({
                "tool": "get_preview_frame",
                "arguments": { "timestamp_ms": 1500, "max_width": 800 }
            }),
        )
        .await;
        assert_eq!(frame_res["ok"], true);
        assert_eq!(frame_res["content"][0]["type"], "image");
        assert_eq!(frame_res["content"][0]["mimeType"], "image/png");
        assert_eq!(
            frame_res["content"][0]["data"],
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB"
        );

        let (_, sb_res) = post_json(
            &router,
            "/api/mcp/call",
            json!({
                "tool": "get_timeline_storyboard",
                "arguments": { "start_ms": 0, "end_ms": 5000, "count": 4, "tile_width": 320 }
            }),
        )
        .await;
        assert_eq!(sb_res["ok"], true);
        assert_eq!(sb_res["content"][0]["type"], "image");
        assert_eq!(sb_res["content"][0]["mimeType"], "image/png");
        let meta: Value =
            serde_json::from_str(sb_res["content"][1]["text"].as_str().unwrap()).unwrap();
        assert_eq!(meta["timestampsMs"].as_array().unwrap().len(), 4);
    }

    #[tokio::test]
    async fn milestone3_transform_color_transitions_and_keyframes_via_mcp() {
        let state = AppState::new_for_test();
        let asset_id = seed_video_asset(&state);
        let router = build_router(state.clone());

        let (_, add_res) = post_json(
            &router,
            "/api/mcp/call",
            json!({
                "tool": "add_clip",
                "arguments": { "asset_id": asset_id, "timeline_start_ms": 0 }
            }),
        )
        .await;
        assert_eq!(add_res["ok"], true);
        let add_payload: Value =
            serde_json::from_str(add_res["content"][0]["text"].as_str().unwrap()).unwrap();
        let clip_id = add_payload["createdIds"][0].as_str().unwrap().to_string();

        // Transform
        let (_, tr_res) = post_json(
            &router,
            "/api/mcp/call",
            json!({
                "tool": "set_clip_transform",
                "arguments": { "clip_id": clip_id, "x": 120.0, "scale_x": 1.25, "opacity": 0.8 }
            }),
        )
        .await;
        assert_eq!(tr_res["ok"], true);

        // Color
        let (_, col_res) = post_json(
            &router,
            "/api/mcp/call",
            json!({
                "tool": "set_clip_color",
                "arguments": { "clip_id": clip_id, "brightness": 0.15, "contrast": 1.2, "saturation": 1.1 }
            }),
        )
        .await;
        assert_eq!(col_res["ok"], true);

        // Add & remove transition
        let (_, add_trans) = post_json(
            &router,
            "/api/mcp/call",
            json!({
                "tool": "add_transition",
                "arguments": {
                    "clip_id": clip_id,
                    "position": "in",
                    "transition_type": "crossfade",
                    "duration_ms": 500
                }
            }),
        )
        .await;
        assert_eq!(add_trans["ok"], true);

        // Keyframe set & delete
        let (_, set_kf) = post_json(
            &router,
            "/api/mcp/call",
            json!({
                "tool": "set_keyframe",
                "arguments": {
                    "clip_id": clip_id,
                    "property": "opacity",
                    "time_ms": 1000,
                    "value": 0.5,
                    "easing": "easeInOut"
                }
            }),
        )
        .await;
        assert_eq!(set_kf["ok"], true);

        {
            let engine = state.engine.lock().unwrap();
            let (_, clip) = engine.find_clip(&clip_id).unwrap();
            assert!((clip.transform.x - 120.0).abs() < 1e-4);
            assert!((clip.transform.opacity - 0.8).abs() < 1e-4);
            assert!((clip.color.contrast - 1.2).abs() < 1e-4);
            assert!(clip.transition_in.is_some());
            assert_eq!(clip.keyframes.len(), 1);
        }

        let (_, del_kf) = post_json(
            &router,
            "/api/mcp/call",
            json!({
                "tool": "delete_keyframe",
                "arguments": { "clip_id": clip_id, "property": "opacity", "time_ms": 1000 }
            }),
        )
        .await;
        assert_eq!(del_kf["ok"], true);

        let (_, rm_trans) = post_json(
            &router,
            "/api/mcp/call",
            json!({
                "tool": "remove_transition",
                "arguments": { "clip_id": clip_id, "position": "in" }
            }),
        )
        .await;
        assert_eq!(rm_trans["ok"], true);

        {
            let engine = state.engine.lock().unwrap();
            let (_, clip) = engine.find_clip(&clip_id).unwrap();
            assert!(clip.transition_in.is_none());
            assert!(clip.keyframes.is_empty());
        }
    }

    #[tokio::test]
    async fn media_endpoint_supports_http_206_range_and_200_ok() {
        let state = AppState::new_for_test();
        let temp_dir = std::env::temp_dir().join(format!(
            "splice-media-test-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&temp_dir).unwrap();
        let sample_path = temp_dir.join("clip [with brackets].mp4");
        let payload: Vec<u8> = (0u8..100u8).collect();
        std::fs::write(&sample_path, &payload).unwrap();

        let asset = MediaAsset {
            id: "asset-range-1".to_string(),
            name: "clip [with brackets].mp4".to_string(),
            path: sample_path.to_string_lossy().to_string(),
            proxy_path: None,
            media_type: MediaType::Video,
            duration_ms: 1000,
            width: Some(1280),
            height: Some(720),
            fps: Some(30.0),
            has_audio: false,
            waveform_peaks: Vec::new(),
        };
        {
            let mut engine = state.engine.lock().unwrap();
            engine.execute(Command::AddAsset { asset }).unwrap();
        }

        let router = build_router(state);

        // 1. 206 Partial Content
        let req = Request::builder()
            .method("GET")
            .uri("/api/media/asset-range-1")
            .header(header::RANGE, "bytes=10-19")
            .body(Body::empty())
            .unwrap();
        let resp = router.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(
            resp.headers().get(header::CONTENT_TYPE).unwrap(),
            "video/mp4"
        );
        assert_eq!(
            resp.headers().get(header::ACCEPT_RANGES).unwrap(),
            "bytes"
        );
        assert_eq!(
            resp.headers().get(header::CONTENT_RANGE).unwrap(),
            "bytes 10-19/100"
        );
        assert_eq!(resp.headers().get(header::CONTENT_LENGTH).unwrap(), "10");
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(&body[..], &payload[10..20]);

        // 2. Full 200 OK without Range header
        let req = Request::builder()
            .method("GET")
            .uri("/api/media/asset-range-1")
            .body(Body::empty())
            .unwrap();
        let resp = router.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(resp.headers().get(header::CONTENT_LENGTH).unwrap(), "100");
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(&body[..], &payload[..]);

        // 3. Unsatisfiable range -> 416
        let req = Request::builder()
            .method("GET")
            .uri("/api/media/asset-range-1")
            .header(header::RANGE, "bytes=500-600")
            .body(Body::empty())
            .unwrap();
        let resp = router.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::RANGE_NOT_SATISFIABLE);

        // 4. Missing asset -> 404
        let req = Request::builder()
            .method("GET")
            .uri("/api/media/nonexistent")
            .body(Body::empty())
            .unwrap();
        let resp = router.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::NOT_FOUND);

        let _ = std::fs::remove_dir_all(&temp_dir);
    }
}
