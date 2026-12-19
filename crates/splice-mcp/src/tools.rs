use serde_json::json;

use crate::protocol::ToolDefinition;

/// Security denylist: Splice MCP intentionally forbids destructive filesystem
/// operations and video rendering/exporting from AI agents.
pub const FORBIDDEN_TOOL_KEYWORDS: &[&str] = &[
    "export_video",
    "start_export",
    "cancel_export",
    "render_video",
    "render",
    "delete_file",
    "remove_file",
];

/// Returns true if the given tool name is explicitly forbidden by Splice's
/// AI safety policy.
pub fn is_forbidden_tool(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    FORBIDDEN_TOOL_KEYWORDS
        .iter()
        .any(|forbidden| lower == *forbidden)
}

/// Returns true if the tool is registered in the Splice Milestones 1 & 2 catalog.
pub fn is_known_tool(name: &str) -> bool {
    all_tools().iter().any(|t| t.name == name)
}

/// Returns the complete MCP tool catalog for Splice Milestones 1 & 2.
///
/// Security guarantee: Contains ZERO video export, render, or disk file
/// deletion tools.
pub fn all_tools() -> Vec<ToolDefinition> {
    vec![
        // -----------------------------------------------------------------
        // Inspection
        // -----------------------------------------------------------------
        ToolDefinition {
            name: "get_project_info".to_string(),
            description: "Get high-level metadata about the currently open Splice project (name, resolution, FPS, sample rate, total duration, playhead position, and track/asset counts).".to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }),
        },
        ToolDefinition {
            name: "get_timeline_state".to_string(),
            description: "Get the full timeline state including tracks, clips, text overlays, audio settings, imported media assets, playhead position, and undo/redo status.".to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "include_waveforms": {
                        "type": "boolean",
                        "description": "Whether to include full waveform peak arrays on media assets (default false to keep responses compact).",
                        "default": false
                    }
                },
                "additionalProperties": false
            }),
        },
        ToolDefinition {
            name: "import_media".to_string(),
            description: "Import a local video, audio, or image file into the Splice project's media library. Probes media metadata via FFprobe and extracts audio waveform peaks.".to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "path": {
                        "type": "string",
                        "description": "Absolute local file path to the media file to import."
                    },
                    "name": {
                        "type": "string",
                        "description": "Optional display name override for the imported asset."
                    }
                },
                "required": ["path"],
                "additionalProperties": false
            }),
        },
        // -----------------------------------------------------------------
        // AI Visual & Audio Preview (NO EXPORT!)
        // -----------------------------------------------------------------
        ToolDefinition {
            name: "get_preview_frame".to_string(),
            description: "Capture the live composited preview frame (video tracks + text/subtitle overlays) at a timeline timestamp as an inline PNG image plus metadata. Does not render or export any file to disk.".to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "timestamp_ms": {
                        "type": "integer",
                        "minimum": 0,
                        "description": "Timeline timestamp in milliseconds to capture."
                    },
                    "max_width": {
                        "type": "integer",
                        "minimum": 64,
                        "maximum": 1920,
                        "default": 960,
                        "description": "Optional maximum width in pixels for the captured PNG frame (default 960)."
                    }
                },
                "required": ["timestamp_ms"],
                "additionalProperties": false
            }),
        },
        ToolDefinition {
            name: "get_timeline_storyboard".to_string(),
            description: "Capture a labeled multi-frame storyboard contact sheet across a timeline time range as a single PNG grid image plus the list of sampled timestamps. Ideal for visually inspecting edits, pacing, and subtitle placement without exporting.".to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "start_ms": {
                        "type": "integer",
                        "minimum": 0,
                        "description": "Start timestamp of the storyboard range in milliseconds."
                    },
                    "end_ms": {
                        "type": "integer",
                        "minimum": 0,
                        "description": "End timestamp of the storyboard range in milliseconds."
                    },
                    "count": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 24,
                        "default": 6,
                        "description": "Number of evenly spaced frames to sample across the range (default 6)."
                    },
                    "tile_width": {
                        "type": "integer",
                        "minimum": 64,
                        "maximum": 960,
                        "default": 320,
                        "description": "Width in pixels of each tile in the storyboard grid (default 320)."
                    }
                },
                "required": ["start_ms", "end_ms"],
                "additionalProperties": false
            }),
        },
        ToolDefinition {
            name: "detect_silence".to_string(),
            description: "Detect silent audio segments in a media asset or timeline clip using FFmpeg silencedetect. Provide either asset_id or clip_id.".to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "asset_id": {
                        "type": "string",
                        "description": "ID of the media asset to analyze (provide either asset_id or clip_id)."
                    },
                    "clip_id": {
                        "type": "string",
                        "description": "ID of the timeline clip to analyze (provide either asset_id or clip_id)."
                    },
                    "threshold_db": {
                        "type": "number",
                        "default": -35,
                        "description": "Silence threshold in dB (default -35)."
                    },
                    "min_duration_ms": {
                        "type": "integer",
                        "minimum": 50,
                        "default": 500,
                        "description": "Minimum silence duration in milliseconds to report (default 500)."
                    }
                },
                "additionalProperties": false
            }),
        },
        ToolDefinition {
            name: "get_audio_levels".to_string(),
            description: "Compute RMS and peak dB audio levels across time buckets for a media asset or clip. Provide either asset_id or clip_id.".to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "asset_id": {
                        "type": "string",
                        "description": "ID of the media asset to analyze (provide either asset_id or clip_id)."
                    },
                    "clip_id": {
                        "type": "string",
                        "description": "ID of the timeline clip to analyze (provide either asset_id or clip_id)."
                    },
                    "start_ms": {
                        "type": "integer",
                        "minimum": 0,
                        "description": "Start timestamp in milliseconds."
                    },
                    "end_ms": {
                        "type": "integer",
                        "minimum": 0,
                        "description": "End timestamp in milliseconds."
                    },
                    "buckets": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 512,
                        "default": 32,
                        "description": "Number of level buckets to return across the range (default 32)."
                    }
                },
                "required": ["start_ms", "end_ms"],
                "additionalProperties": false
            }),
        },
        // -----------------------------------------------------------------
        // Timeline Editing
        // -----------------------------------------------------------------
        ToolDefinition {
            name: "add_clip".to_string(),
            description: "Add a media clip referencing an imported asset onto a timeline track.".to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "track_id": {
                        "type": "string",
                        "description": "Target track ID (or omit to auto-select a compatible track)."
                    },
                    "asset_id": {
                        "type": "string",
                        "description": "ID of the imported media asset."
                    },
                    "timeline_start_ms": {
                        "type": "integer",
                        "minimum": 0,
                        "description": "Start position of the clip on the timeline in milliseconds."
                    },
                    "source_in_ms": {
                        "type": "integer",
                        "minimum": 0,
                        "description": "Optional source media in-point in milliseconds (default 0)."
                    },
                    "source_out_ms": {
                        "type": "integer",
                        "minimum": 1,
                        "description": "Optional source media out-point in milliseconds (default asset duration)."
                    },
                    "name": {
                        "type": "string",
                        "description": "Optional display name for the clip."
                    }
                },
                "required": ["asset_id", "timeline_start_ms"],
                "additionalProperties": false
            }),
        },
        ToolDefinition {
            name: "move_clip".to_string(),
            description: "Move an existing clip to a new timeline start position, and optionally to another compatible track.".to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "clip_id": {
                        "type": "string",
                        "description": "ID of the clip to move."
                    },
                    "timeline_start_ms": {
                        "type": "integer",
                        "minimum": 0,
                        "description": "New timeline start position in milliseconds."
                    },
                    "target_track_id": {
                        "type": "string",
                        "description": "Optional destination track ID."
                    }
                },
                "required": ["clip_id", "timeline_start_ms"],
                "additionalProperties": false
            }),
        },
        ToolDefinition {
            name: "trim_clip".to_string(),
            description: "Trim a clip's source in/out boundaries and optionally adjust its timeline start position.".to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "clip_id": {
                        "type": "string",
                        "description": "ID of the clip to trim."
                    },
                    "source_in_ms": {
                        "type": "integer",
                        "minimum": 0,
                        "description": "New source in-point in milliseconds."
                    },
                    "source_out_ms": {
                        "type": "integer",
                        "minimum": 1,
                        "description": "New source out-point in milliseconds."
                    },
                    "timeline_start_ms": {
                        "type": "integer",
                        "minimum": 0,
                        "description": "Optional updated timeline start position in milliseconds."
                    }
                },
                "required": ["clip_id"],
                "additionalProperties": false
            }),
        },
        ToolDefinition {
            name: "split_clip".to_string(),
            description: "Split a clip into two adjacent clips at the specified timeline timestamp.".to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "clip_id": {
                        "type": "string",
                        "description": "ID of the clip to split."
                    },
                    "split_at_ms": {
                        "type": "integer",
                        "minimum": 0,
                        "description": "Timeline timestamp in milliseconds at which to split the clip."
                    }
                },
                "required": ["clip_id", "split_at_ms"],
                "additionalProperties": false
            }),
        },
        ToolDefinition {
            name: "delete_clip".to_string(),
            description: "Remove a clip from the timeline. Non-destructive: never deletes media files on disk.".to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "clip_id": {
                        "type": "string",
                        "description": "ID of the timeline clip to remove."
                    }
                },
                "required": ["clip_id"],
                "additionalProperties": false
            }),
        },
        ToolDefinition {
            name: "set_clip_speed".to_string(),
            description: "Set the playback speed multiplier for a clip (e.g., 0.5 for half speed, 1.0 for normal, 2.0 for double speed).".to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "clip_id": {
                        "type": "string",
                        "description": "ID of the clip."
                    },
                    "speed": {
                        "type": "number",
                        "exclusiveMinimum": 0,
                        "maximum": 16,
                        "description": "Playback speed multiplier (e.g., 0.25 to 16.0)."
                    }
                },
                "required": ["clip_id", "speed"],
                "additionalProperties": false
            }),
        },
        ToolDefinition {
            name: "batch_edit".to_string(),
            description: "Execute multiple timeline editing tool calls atomically as a single undoable transaction.".to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "operations": {
                        "type": "array",
                        "minItems": 1,
                        "description": "Ordered list of timeline edit operations to apply atomically.",
                        "items": {
                            "type": "object",
                            "properties": {
                                "tool": {
                                    "type": "string",
                                    "description": "Name of an allowed mutating Splice tool (e.g., move_clip, trim_clip, split_clip, delete_clip, add_text_overlay)."
                                },
                                "arguments": {
                                    "type": "object",
                                    "description": "Arguments object for the tool."
                                }
                            },
                            "required": ["tool", "arguments"]
                        }
                    }
                },
                "required": ["operations"],
                "additionalProperties": false
            }),
        },
        // -----------------------------------------------------------------
        // Text & Subtitle
        // -----------------------------------------------------------------
        ToolDefinition {
            name: "add_text_overlay".to_string(),
            description: "Add a styled text or subtitle overlay clip onto a text track.".to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "track_id": {
                        "type": "string",
                        "description": "Optional target text track ID (auto-selects or creates a text track if omitted)."
                    },
                    "content": {
                        "type": "string",
                        "description": "Text content to display."
                    },
                    "timeline_start_ms": {
                        "type": "integer",
                        "minimum": 0,
                        "description": "Start timestamp on the timeline in milliseconds."
                    },
                    "duration_ms": {
                        "type": "integer",
                        "minimum": 1,
                        "description": "Duration of the text overlay in milliseconds."
                    },
                    "font_family": {
                        "type": "string",
                        "default": "Inter",
                        "description": "Font family name (default 'Inter')."
                    },
                    "font_size": {
                        "type": "number",
                        "minimum": 8,
                        "default": 48,
                        "description": "Font size in pixels (default 48)."
                    },
                    "color": {
                        "type": "string",
                        "default": "#ffffff",
                        "description": "CSS text color (default '#ffffff')."
                    },
                    "bg_color": {
                        "type": "string",
                        "description": "Optional CSS background box color (e.g., 'rgba(0,0,0,0.65)')."
                    },
                    "x": {
                        "type": "number",
                        "minimum": 0,
                        "maximum": 1,
                        "default": 0.5,
                        "description": "Normalized horizontal position 0.0..1.0 (default 0.5)."
                    },
                    "y": {
                        "type": "number",
                        "minimum": 0,
                        "maximum": 1,
                        "default": 0.85,
                        "description": "Normalized vertical position 0.0..1.0 (default 0.85)."
                    },
                    "align": {
                        "type": "string",
                        "enum": ["left", "center", "right"],
                        "default": "center",
                        "description": "Text alignment: left, center, or right."
                    }
                },
                "required": ["content", "timeline_start_ms", "duration_ms"],
                "additionalProperties": false
            }),
        },
        ToolDefinition {
            name: "update_text_overlay".to_string(),
            description: "Update the content or styling properties of an existing text/subtitle overlay clip.".to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "clip_id": {
                        "type": "string",
                        "description": "ID of the text clip to update."
                    },
                    "content": {
                        "type": "string",
                        "description": "Updated text content."
                    },
                    "font_family": {
                        "type": "string",
                        "description": "Updated font family."
                    },
                    "font_size": {
                        "type": "number",
                        "minimum": 8,
                        "description": "Updated font size in pixels."
                    },
                    "color": {
                        "type": "string",
                        "description": "Updated CSS text color."
                    },
                    "bg_color": {
                        "type": ["string", "null"],
                        "description": "Updated CSS background box color, or null to clear."
                    },
                    "x": {
                        "type": "number",
                        "minimum": 0,
                        "maximum": 1,
                        "description": "Updated normalized horizontal position 0.0..1.0."
                    },
                    "y": {
                        "type": "number",
                        "minimum": 0,
                        "maximum": 1,
                        "description": "Updated normalized vertical position 0.0..1.0."
                    },
                    "align": {
                        "type": "string",
                        "enum": ["left", "center", "right"],
                        "description": "Updated text alignment."
                    }
                },
                "required": ["clip_id"],
                "additionalProperties": false
            }),
        },
        ToolDefinition {
            name: "import_srt".to_string(),
            description: "Parse SubRip (.srt) subtitle text and insert timed text overlay clips onto a text track.".to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "srt_content": {
                        "type": "string",
                        "description": "Raw SRT subtitle text content."
                    },
                    "track_id": {
                        "type": "string",
                        "description": "Optional target text track ID."
                    },
                    "offset_ms": {
                        "type": "integer",
                        "minimum": 0,
                        "default": 0,
                        "description": "Optional timeline offset in milliseconds added to every cue."
                    }
                },
                "required": ["srt_content"],
                "additionalProperties": false
            }),
        },
        ToolDefinition {
            name: "export_srt".to_string(),
            description: "Generate SubRip (.srt) subtitle text from the project's text/subtitle track(s). Returns subtitle text only; does not export video.".to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "track_id": {
                        "type": "string",
                        "description": "Optional text track ID to export (exports all text tracks if omitted)."
                    }
                },
                "additionalProperties": false
            }),
        },
        // -----------------------------------------------------------------
        // Audio Controls
        // -----------------------------------------------------------------
        ToolDefinition {
            name: "set_clip_audio".to_string(),
            description: "Update a clip's audio settings (volume, mute state, fade-in, and fade-out).".to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "clip_id": {
                        "type": "string",
                        "description": "ID of the clip to adjust."
                    },
                    "volume": {
                        "type": "number",
                        "minimum": 0,
                        "maximum": 2.0,
                        "description": "Linear volume gain from 0.0 (silent) to 2.0 (200%)."
                    },
                    "muted": {
                        "type": "boolean",
                        "description": "Whether the clip's audio is muted."
                    },
                    "fade_in_ms": {
                        "type": "integer",
                        "minimum": 0,
                        "description": "Audio fade-in duration in milliseconds."
                    },
                    "fade_out_ms": {
                        "type": "integer",
                        "minimum": 0,
                        "description": "Audio fade-out duration in milliseconds."
                    }
                },
                "required": ["clip_id"],
                "additionalProperties": false
            }),
        },
        ToolDefinition {
            name: "detach_audio".to_string(),
            description: "Detach audio from a video clip into a separate clip on an audio track and mute the original video clip's audio.".to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "clip_id": {
                        "type": "string",
                        "description": "ID of the video clip whose audio should be detached."
                    },
                    "target_track_id": {
                        "type": "string",
                        "description": "Optional destination audio track ID (auto-selects or creates one if omitted)."
                    }
                },
                "required": ["clip_id"],
                "additionalProperties": false
            }),
        },
        // -----------------------------------------------------------------
        // Visual Effects, Transitions & Keyframes (Milestone 3)
        // -----------------------------------------------------------------
        ToolDefinition {
            name: "set_clip_transform".to_string(),
            description: "Update a clip's spatial transform properties (position, scale, rotation, and opacity).".to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "clip_id": {
                        "type": "string",
                        "description": "ID of the clip to transform."
                    },
                    "x": {
                        "type": "number",
                        "description": "Horizontal offset in normalized coordinates (0.0 is centered)."
                    },
                    "y": {
                        "type": "number",
                        "description": "Vertical offset in normalized coordinates (0.0 is centered)."
                    },
                    "scale_x": {
                        "type": "number",
                        "exclusiveMinimum": 0,
                        "description": "Horizontal scale factor (1.0 is 100%)."
                    },
                    "scale_y": {
                        "type": "number",
                        "exclusiveMinimum": 0,
                        "description": "Vertical scale factor (1.0 is 100%)."
                    },
                    "rotation": {
                        "type": "number",
                        "description": "Rotation angle in degrees."
                    },
                    "opacity": {
                        "type": "number",
                        "minimum": 0,
                        "maximum": 1,
                        "description": "Clip opacity from 0.0 (transparent) to 1.0 (opaque)."
                    }
                },
                "required": ["clip_id"],
                "additionalProperties": false
            }),
        },
        ToolDefinition {
            name: "set_clip_color".to_string(),
            description: "Adjust a clip's color grading parameters (brightness, contrast, and saturation).".to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "clip_id": {
                        "type": "string",
                        "description": "ID of the clip to color-grade."
                    },
                    "brightness": {
                        "type": "number",
                        "minimum": -1,
                        "maximum": 1,
                        "description": "Brightness adjustment from -1.0 to 1.0 (0.0 is neutral)."
                    },
                    "contrast": {
                        "type": "number",
                        "minimum": 0,
                        "maximum": 3,
                        "description": "Contrast multiplier (1.0 is neutral)."
                    },
                    "saturation": {
                        "type": "number",
                        "minimum": 0,
                        "maximum": 3,
                        "description": "Saturation multiplier (0.0 is grayscale, 1.0 is neutral)."
                    }
                },
                "required": ["clip_id"],
                "additionalProperties": false
            }),
        },
        ToolDefinition {
            name: "add_transition".to_string(),
            description: "Add or replace an intro ('in') or outro ('out') transition on a clip.".to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "clip_id": {
                        "type": "string",
                        "description": "ID of the clip to attach the transition to."
                    },
                    "position": {
                        "type": "string",
                        "enum": ["in", "out"],
                        "description": "Whether to apply the transition at the start ('in') or end ('out') of the clip."
                    },
                    "transition_type": {
                        "type": "string",
                        "enum": ["crossfade", "dissolve", "wipeLeft", "wipeRight", "slideLeft", "slideRight"],
                        "description": "Visual transition style."
                    },
                    "duration_ms": {
                        "type": "integer",
                        "minimum": 1,
                        "description": "Duration of the transition in milliseconds."
                    }
                },
                "required": ["clip_id", "position", "transition_type", "duration_ms"],
                "additionalProperties": false
            }),
        },
        ToolDefinition {
            name: "remove_transition".to_string(),
            description: "Remove an existing 'in' or 'out' transition from a clip.".to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "clip_id": {
                        "type": "string",
                        "description": "ID of the clip."
                    },
                    "position": {
                        "type": "string",
                        "enum": ["in", "out"],
                        "description": "Which transition edge to remove ('in' or 'out')."
                    }
                },
                "required": ["clip_id", "position"],
                "additionalProperties": false
            }),
        },
        ToolDefinition {
            name: "set_keyframe".to_string(),
            description: "Create or update an animation keyframe on a clip property at a clip-local timestamp.".to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "clip_id": {
                        "type": "string",
                        "description": "ID of the clip."
                    },
                    "property": {
                        "type": "string",
                        "enum": ["x", "y", "scaleX", "scaleY", "rotation", "opacity", "brightness", "contrast", "saturation", "volume"],
                        "description": "Animatable clip property name."
                    },
                    "time_ms": {
                        "type": "integer",
                        "minimum": 0,
                        "description": "Clip-local timestamp in milliseconds."
                    },
                    "value": {
                        "type": "number",
                        "description": "Target property value at this keyframe."
                    },
                    "easing": {
                        "type": "string",
                        "enum": ["linear", "easeIn", "easeOut", "easeInOut"],
                        "default": "linear",
                        "description": "Interpolation easing curve from this keyframe to the next (default 'linear')."
                    }
                },
                "required": ["clip_id", "property", "time_ms", "value"],
                "additionalProperties": false
            }),
        },
        ToolDefinition {
            name: "delete_keyframe".to_string(),
            description: "Delete an animation keyframe from a clip by property and clip-local timestamp.".to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "clip_id": {
                        "type": "string",
                        "description": "ID of the clip."
                    },
                    "property": {
                        "type": "string",
                        "enum": ["x", "y", "scaleX", "scaleY", "rotation", "opacity", "brightness", "contrast", "saturation", "volume"],
                        "description": "Animatable clip property name."
                    },
                    "time_ms": {
                        "type": "integer",
                        "minimum": 0,
                        "description": "Clip-local timestamp in milliseconds of the keyframe to remove."
                    }
                },
                "required": ["clip_id", "property", "time_ms"],
                "additionalProperties": false
            }),
        },
        // -----------------------------------------------------------------
        // History & Playhead
        // -----------------------------------------------------------------
        ToolDefinition {
            name: "undo".to_string(),
            description: "Undo the most recent timeline edit operation.".to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }),
        },
        ToolDefinition {
            name: "redo".to_string(),
            description: "Redo the most recently undone timeline edit operation.".to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }),
        },
        ToolDefinition {
            name: "seek_playhead".to_string(),
            description: "Move the timeline playhead to a specific timestamp in milliseconds.".to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "timestamp_ms": {
                        "type": "integer",
                        "minimum": 0,
                        "description": "Target playhead position in milliseconds."
                    }
                },
                "required": ["timestamp_ms"],
                "additionalProperties": false
            }),
        },
    ]
}
