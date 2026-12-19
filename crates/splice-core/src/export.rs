use std::collections::HashMap;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::error::{Result, SpliceError};
use crate::model::{MediaAsset, MediaType, Project, TextOverlay};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ExportPreset {
    #[default]
    Youtube1080p,
    FourK,
    Vertical9x16,
    Custom,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ExportCodec {
    #[default]
    H264,
    H265,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportSettings {
    pub output_path: String,
    #[serde(default)]
    pub preset: ExportPreset,
    #[serde(default = "default_export_width")]
    pub width: u32,
    #[serde(default = "default_export_height")]
    pub height: u32,
    #[serde(default = "default_export_fps")]
    pub fps: f64,
    #[serde(default)]
    pub codec: ExportCodec,
    #[serde(default = "default_export_crf")]
    pub crf: u8,
    #[serde(default = "default_export_audio_bitrate")]
    pub audio_bitrate_kbps: u32,
}

fn default_export_width() -> u32 {
    1920
}
fn default_export_height() -> u32 {
    1080
}
fn default_export_fps() -> f64 {
    30.0
}
fn default_export_crf() -> u8 {
    20
}
fn default_export_audio_bitrate() -> u32 {
    192
}

impl Default for ExportSettings {
    fn default() -> Self {
        Self {
            output_path: String::new(),
            preset: ExportPreset::Youtube1080p,
            width: 1920,
            height: 1080,
            fps: 30.0,
            codec: ExportCodec::H264,
            crf: 20,
            audio_bitrate_kbps: 192,
        }
    }
}

impl ExportSettings {
    /// Resolve output dimensions based on `preset`, ensuring even dimensions for YUV420P codecs.
    pub fn effective_dimensions(&self) -> (u32, u32) {
        let (w, h) = match self.preset {
            ExportPreset::Youtube1080p => (1920, 1080),
            ExportPreset::FourK => (3840, 2160),
            ExportPreset::Vertical9x16 => (1080, 1920),
            ExportPreset::Custom => (self.width, self.height),
        };
        let even_w = (w & !1).max(16);
        let even_h = (h & !1).max(16);
        (even_w, even_h)
    }
}

/// Escape text safely for FFmpeg `drawtext=text='...'`.
fn escape_drawtext(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 8);
    for ch in text.chars() {
        match ch {
            '\\' => out.push_str("\\\\\\\\"),
            '\'' => out.push_str("'\\\\\\''"),
            ':' => out.push_str("\\:"),
            '%' => out.push_str("\\%"),
            '\n' => out.push_str("\\n"),
            '\r' => {}
            _ => out.push(ch),
        }
    }
    out
}

/// Convert CSS color (`#rrggbb` or `rgba(r,g,b,a)`) into an FFmpeg color string (`0xRRGGBB@alpha`).
fn css_color_to_ffmpeg(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(hex) = trimmed.strip_prefix('#') {
        if hex.len() == 6 {
            return format!("0x{hex}");
        }
        if hex.len() == 3 {
            let mut chars = hex.chars();
            if let (Some(r), Some(g), Some(b)) = (chars.next(), chars.next(), chars.next()) {
                return format!("0x{r}{r}{g}{g}{b}{b}");
            }
        }
    }
    if let Some(inner) = trimmed
        .strip_prefix("rgba(")
        .and_then(|s| s.strip_suffix(')'))
    {
        let parts: Vec<&str> = inner.split(',').map(|s| s.trim()).collect();
        if parts.len() == 4 {
            if let (Ok(r), Ok(g), Ok(b), Ok(a)) = (
                parts[0].parse::<u8>(),
                parts[1].parse::<u8>(),
                parts[2].parse::<u8>(),
                parts[3].parse::<f32>(),
            ) {
                return format!("0x{r:02x}{g:02x}{b:02x}@{:.2}", a.clamp(0.0, 1.0));
            }
        }
    }
    if let Some(inner) = trimmed
        .strip_prefix("rgb(")
        .and_then(|s| s.strip_suffix(')'))
    {
        let parts: Vec<&str> = inner.split(',').map(|s| s.trim()).collect();
        if parts.len() == 3 {
            if let (Ok(r), Ok(g), Ok(b)) = (
                parts[0].parse::<u8>(),
                parts[1].parse::<u8>(),
                parts[2].parse::<u8>(),
            ) {
                return format!("0x{r:02x}{g:02x}{b:02x}");
            }
        }
    }
    "white".to_string()
}

/// Build chained `atempo` filters for arbitrary positive speed multipliers.
fn build_atempo_filters(speed: f64) -> Vec<String> {
    let mut filters = Vec::new();
    let mut remaining = speed.clamp(0.1, 16.0);
    while remaining > 2.0 {
        filters.push("atempo=2.0".to_string());
        remaining /= 2.0;
    }
    while remaining < 0.5 {
        filters.push("atempo=0.5".to_string());
        remaining /= 0.5;
    }
    if (remaining - 1.0).abs() > 1e-3 {
        filters.push(format!("atempo={remaining:.4}"));
    }
    filters
}

fn default_system_fontfile() -> Option<String> {
    #[cfg(windows)]
    {
        for candidate in [
            "C:/Windows/Fonts/arial.ttf",
            "C:/Windows/Fonts/segoeui.ttf",
            "C:/Windows/Fonts/calibri.ttf",
        ] {
            if Path::new(candidate).is_file() {
                return Some(candidate.replace(':', "\\:"));
            }
        }
        None
    }
    #[cfg(not(windows))]
    {
        for candidate in [
            "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
            "/System/Library/Fonts/Helvetica.ttc",
        ] {
            if Path::new(candidate).is_file() {
                return Some(candidate.to_string());
            }
        }
        None
    }
}

fn build_drawtext_filter(
    overlay: &TextOverlay,
    start_sec: f64,
    end_sec: f64,
    canvas_w: u32,
    canvas_h: u32,
) -> String {
    let escaped = escape_drawtext(&overlay.content);
    let color = css_color_to_ffmpeg(&overlay.color);
    let fontsize = overlay.font_size.clamp(8.0, 400.0);

    // Normalized x/y in [0..1] (fallback to pixel if > 1.0)
    let x_px = if overlay.x <= 1.0 {
        (overlay.x.clamp(0.0, 1.0) * canvas_w as f32).round() as i32
    } else {
        overlay.x.round() as i32
    };
    let y_px = if overlay.y <= 1.0 {
        (overlay.y.clamp(0.0, 1.0) * canvas_h as f32).round() as i32
    } else {
        overlay.y.round() as i32
    };

    let x_expr = match overlay.align.to_ascii_lowercase().as_str() {
        "left" => format!("{x_px}"),
        "right" => format!("{x_px}-text_w"),
        _ => format!("{x_px}-text_w/2"),
    };
    let y_expr = format!("{y_px}-text_h/2");

    let mut parts = Vec::new();
    if let Some(fontfile) = default_system_fontfile() {
        parts.push(format!("fontfile='{fontfile}'"));
    }
    parts.push(format!("text='{escaped}'"));
    parts.push(format!("fontsize={fontsize:.1}"));
    parts.push(format!("fontcolor={color}"));
    parts.push(format!("x={x_expr}"));
    parts.push(format!("y={y_expr}"));

    if let Some(bg) = &overlay.bg_color {
        if !bg.trim().is_empty() && bg.trim() != "transparent" {
            parts.push("box=1".to_string());
            parts.push(format!("boxcolor={}", css_color_to_ffmpeg(bg)));
            parts.push("boxborderw=8".to_string());
        }
    }

    parts.push(format!("enable='between(t,{start_sec:.3},{end_sec:.3})'"));
    format!("drawtext={}", parts.join(":"))
}

/// Compile a Splice `Project` and `ExportSettings` into a complete FFmpeg CLI argument list.
///
/// Includes `-y` and `-progress pipe:1` so callers can stream real-time render progress.
pub fn build_ffmpeg_export_args(
    project: &Project,
    settings: &ExportSettings,
) -> Result<Vec<String>> {
    if settings.output_path.trim().is_empty() {
        return Err(SpliceError::InvalidOperation(
            "export output_path must not be empty".into(),
        ));
    }
    if !settings.fps.is_finite() || settings.fps <= 0.0 {
        return Err(SpliceError::InvalidOperation(format!(
            "export fps must be positive, got {}",
            settings.fps
        )));
    }

    let total_ms = project.total_duration_ms();
    if total_ms == 0 {
        return Err(SpliceError::InvalidOperation(
            "cannot export an empty timeline (total duration is 0ms)".into(),
        ));
    }

    let (out_w, out_h) = settings.effective_dimensions();
    let total_sec = (total_ms as f64) / 1000.0;
    let sample_rate = project.settings.sample_rate.max(8_000);

    let asset_map: HashMap<&str, &MediaAsset> = project
        .assets
        .iter()
        .map(|a| (a.id.as_str(), a))
        .collect();

    let mut args: Vec<String> = vec![
        "-y".into(),
        "-hide_banner".into(),
        "-nostats".into(),
        "-progress".into(),
        "pipe:1".into(),
    ];

    // Input 0: base black canvas
    args.extend([
        "-f".into(),
        "lavfi".into(),
        "-i".into(),
        format!(
            "color=c=black:s={out_w}x{out_h}:r={:.3}:d={total_sec:.3}",
            settings.fps
        ),
    ]);

    let mut next_input_idx: usize = 1;
    let mut filter_parts: Vec<String> = Vec::new();
    let mut current_video_label = "[0:v]format=rgba[vbase];".to_string();
    filter_parts.push(current_video_label);
    current_video_label = "[vbase]".to_string();

    let mut video_clip_counter: usize = 0;
    let mut audio_labels: Vec<String> = Vec::new();
    let mut audio_clip_counter: usize = 0;

    // 1. Visual clips across all unmuted tracks (later tracks composite on top of earlier tracks)
    for track in &project.tracks {
        if track.muted {
            continue;
        }
        for clip in &track.clips {
            if clip.text.is_some() {
                continue;
            }
            let Some(asset_id) = clip.asset_id.as_deref() else {
                continue;
            };
            let Some(asset) = asset_map.get(asset_id).copied() else {
                continue;
            };
            if asset.media_type == MediaType::Audio {
                continue;
            }

            let speed = if clip.speed.is_finite() && clip.speed > 0.0 {
                clip.speed.clamp(0.1, 16.0)
            } else {
                1.0
            };
            let start_sec = (clip.timeline_start_ms as f64) / 1000.0;
            let clip_dur_ms = clip.timeline_duration_ms();
            if clip_dur_ms == 0 {
                continue;
            }
            let clip_dur_sec = (clip_dur_ms as f64) / 1000.0;
            let end_sec = start_sec + clip_dur_sec;
            let in_sec = (clip.source_in_ms as f64) / 1000.0;
            let out_sec = (clip.source_out_ms as f64) / 1000.0;

            let input_idx = next_input_idx;
            next_input_idx += 1;

            if asset.media_type == MediaType::Image {
                args.extend([
                    "-loop".into(),
                    "1".into(),
                    "-t".into(),
                    format!("{clip_dur_sec:.3}"),
                    "-i".into(),
                    asset.path.clone(),
                ]);
            } else {
                args.extend(["-i".into(), asset.path.clone()]);
            }

            // Build video clip chain
            let mut vchain: Vec<String> = Vec::new();
            if asset.media_type == MediaType::Image {
                vchain.push(format!("fps={:.3}", settings.fps));
                vchain.push(format!("trim=duration={clip_dur_sec:.3}"));
                vchain.push("setpts=PTS-STARTPTS".to_string());
            } else {
                vchain.push(format!("trim=start={in_sec:.3}:end={out_sec:.3}"));
                vchain.push(format!("setpts=(PTS-STARTPTS)/{speed:.4}"));
                vchain.push(format!("fps={:.3}", settings.fps));
            }

            // Scale respecting transform scale_x / scale_y
            let scaled_w = (((out_w as f32) * clip.transform.scale_x.abs().max(0.05)).round()
                as u32)
                .max(2)
                & !1;
            let scaled_h = (((out_h as f32) * clip.transform.scale_y.abs().max(0.05)).round()
                as u32)
                .max(2)
                & !1;
            vchain.push(format!(
                "scale={scaled_w}:{scaled_h}:force_original_aspect_ratio=decrease"
            ));

            // Color adjustment (eq)
            let b = clip.color.brightness.clamp(-1.0, 1.0);
            let c = clip.color.contrast.clamp(0.0, 4.0);
            let s = clip.color.saturation.clamp(0.0, 3.0);
            if b.abs() > 1e-3 || (c - 1.0).abs() > 1e-3 || (s - 1.0).abs() > 1e-3 {
                vchain.push(format!("eq=brightness={b:.3}:contrast={c:.3}:saturation={s:.3}"));
            }

            vchain.push("format=rgba".to_string());

            // Opacity
            let opacity = clip.transform.opacity.clamp(0.0, 1.0);
            if opacity < 0.999 {
                vchain.push(format!("colorchannelmixer=aa={opacity:.3}"));
            }

            // Transitions (in/out alpha fades evaluated in clip-local PTS)
            if let Some(tr_in) = &clip.transition_in {
                let d = ((tr_in.duration_ms as f64) / 1000.0).min(clip_dur_sec);
                if d > 0.001 {
                    vchain.push(format!("fade=t=in:st=0:d={d:.3}:alpha=1"));
                }
            }
            if let Some(tr_out) = &clip.transition_out {
                let d = ((tr_out.duration_ms as f64) / 1000.0).min(clip_dur_sec);
                if d > 0.001 {
                    let st = (clip_dur_sec - d).max(0.0);
                    vchain.push(format!("fade=t=out:st={st:.3}:d={d:.3}:alpha=1"));
                }
            }

            // Shift PTS to timeline position
            if clip.timeline_start_ms > 0 {
                vchain.push(format!("setpts=PTS+{start_sec:.3}/TB"));
            }

            let clip_vlabel = format!("[vc{video_clip_counter}]");
            let next_comp_label = format!("[vcomp{video_clip_counter}]");
            video_clip_counter += 1;

            filter_parts.push(format!("[{input_idx}:v]{}{clip_vlabel};", vchain.join(",")));

            let x_off = clip.transform.x.round() as i32;
            let y_off = clip.transform.y.round() as i32;
            let x_expr = format!("(W-w)/2+({x_off})");
            let y_expr = format!("(H-h)/2+({y_off})");

            filter_parts.push(format!(
                "{current_video_label}{clip_vlabel}overlay=x='{x_expr}':y='{y_expr}':enable='between(t,{start_sec:.3},{end_sec:.3})':eof_action=pass{next_comp_label};"
            ));
            current_video_label = next_comp_label;

            // Embedded audio from video clip if present and unmuted
            if asset.has_audio && !clip.audio.muted {
                let alabel = build_audio_clip_chain(
                    input_idx,
                    in_sec,
                    out_sec,
                    speed,
                    clip.timeline_start_ms,
                    clip_dur_sec,
                    clip.audio.volume,
                    clip.audio.fade_in_ms,
                    clip.audio.fade_out_ms,
                    sample_rate,
                    audio_clip_counter,
                    &mut filter_parts,
                );
                audio_labels.push(alabel);
                audio_clip_counter += 1;
            }
        }
    }

    // 2. Standalone audio clips across all unmuted tracks
    for track in &project.tracks {
        if track.muted {
            continue;
        }
        for clip in &track.clips {
            if clip.audio.muted || clip.text.is_some() {
                continue;
            }
            let Some(asset_id) = clip.asset_id.as_deref() else {
                continue;
            };
            let Some(asset) = asset_map.get(asset_id).copied() else {
                continue;
            };
            // Video clips already had their embedded audio mixed in pass 1
            if asset.media_type != MediaType::Audio {
                continue;
            }

            let clip_dur_ms = clip.timeline_duration_ms();
            if clip_dur_ms == 0 {
                continue;
            }
            let speed = if clip.speed.is_finite() && clip.speed > 0.0 {
                clip.speed.clamp(0.1, 16.0)
            } else {
                1.0
            };
            let in_sec = (clip.source_in_ms as f64) / 1000.0;
            let out_sec = (clip.source_out_ms as f64) / 1000.0;
            let clip_dur_sec = (clip_dur_ms as f64) / 1000.0;

            let input_idx = next_input_idx;
            next_input_idx += 1;
            args.extend(["-i".into(), asset.path.clone()]);

            let alabel = build_audio_clip_chain(
                input_idx,
                in_sec,
                out_sec,
                speed,
                clip.timeline_start_ms,
                clip_dur_sec,
                clip.audio.volume,
                clip.audio.fade_in_ms,
                clip.audio.fade_out_ms,
                sample_rate,
                audio_clip_counter,
                &mut filter_parts,
            );
            audio_labels.push(alabel);
            audio_clip_counter += 1;
        }
    }

    // 3. Text overlay clips across all unmuted tracks
    let mut drawtext_filters: Vec<String> = Vec::new();
    for track in &project.tracks {
        if track.muted {
            continue;
        }
        for clip in &track.clips {
            let Some(overlay) = &clip.text else {
                continue;
            };
            if overlay.content.trim().is_empty() {
                continue;
            }
            let start_sec = (clip.timeline_start_ms as f64) / 1000.0;
            let end_sec = (clip.timeline_end_ms() as f64) / 1000.0;
            if end_sec <= start_sec {
                continue;
            }
            drawtext_filters.push(build_drawtext_filter(
                overlay, start_sec, end_sec, out_w, out_h,
            ));
        }
    }

    let final_video_label = "[vout]".to_string();
    if drawtext_filters.is_empty() {
        filter_parts.push(format!(
            "{current_video_label}format=yuv420p{final_video_label};"
        ));
    } else {
        filter_parts.push(format!(
            "{current_video_label}{},format=yuv420p{final_video_label};",
            drawtext_filters.join(",")
        ));
    }

    // 4. Final audio mix (or silent bed if no audio clips exist)
    if audio_labels.is_empty() {
        filter_parts.push(format!(
            "anullsrc=r={sample_rate}:cl=stereo,atrim=0:{total_sec:.3}[aout]"
        ));
    } else if audio_labels.len() == 1 {
        filter_parts.push(format!(
            "{}atrim=0:{total_sec:.3}[aout]",
            audio_labels[0]
        ));
    } else {
        filter_parts.push(format!(
            "{}amix=inputs={}:duration=longest:dropout_transition=0:normalize=0,atrim=0:{total_sec:.3}[aout]",
            audio_labels.join(""),
            audio_labels.len()
        ));
    }

    let filter_complex = filter_parts.concat();

    let vcodec = match settings.codec {
        ExportCodec::H264 => "libx264",
        ExportCodec::H265 => "libx265",
    };

    args.extend([
        "-filter_complex".into(),
        filter_complex,
        "-map".into(),
        final_video_label,
        "-map".into(),
        "[aout]".into(),
        "-c:v".into(),
        vcodec.into(),
        "-crf".into(),
        settings.crf.clamp(0, 51).to_string(),
        "-preset".into(),
        "medium".into(),
        "-pix_fmt".into(),
        "yuv420p".into(),
        "-r".into(),
        format!("{:.3}", settings.fps),
        "-c:a".into(),
        "aac".into(),
        "-b:a".into(),
        format!("{}k", settings.audio_bitrate_kbps.clamp(32, 512)),
        "-ar".into(),
        sample_rate.to_string(),
        "-movflags".into(),
        "+faststart".into(),
        "-t".into(),
        format!("{total_sec:.3}"),
        settings.output_path.clone(),
    ]);

    Ok(args)
}

#[allow(clippy::too_many_arguments)]
fn build_audio_clip_chain(
    input_idx: usize,
    in_sec: f64,
    out_sec: f64,
    speed: f64,
    timeline_start_ms: u64,
    clip_dur_sec: f64,
    volume: f32,
    fade_in_ms: u64,
    fade_out_ms: u64,
    sample_rate: u32,
    counter: usize,
    filter_parts: &mut Vec<String>,
) -> String {
    let mut achain: Vec<String> = vec![
        format!("atrim=start={in_sec:.3}:end={out_sec:.3}"),
        "asetpts=PTS-STARTPTS".to_string(),
    ];

    achain.extend(build_atempo_filters(speed));

    let vol = volume.clamp(0.0, 4.0);
    if (vol - 1.0).abs() > 1e-3 {
        achain.push(format!("volume={vol:.3}"));
    }

    if fade_in_ms > 0 {
        let d = ((fade_in_ms as f64) / 1000.0).min(clip_dur_sec);
        if d > 0.001 {
            achain.push(format!("afade=t=in:st=0:d={d:.3}"));
        }
    }
    if fade_out_ms > 0 {
        let d = ((fade_out_ms as f64) / 1000.0).min(clip_dur_sec);
        if d > 0.001 {
            let st = (clip_dur_sec - d).max(0.0);
            achain.push(format!("afade=t=out:st={st:.3}:d={d:.3}"));
        }
    }

    achain.push(format!(
        "aformat=sample_fmts=fltp:sample_rates={sample_rate}:channel_layouts=stereo"
    ));

    if timeline_start_ms > 0 {
        achain.push(format!("adelay={timeline_start_ms}|{timeline_start_ms}"));
    }

    let label = format!("[ac{counter}]");
    filter_parts.push(format!("[{input_idx}:a]{}{label};", achain.join(",")));
    label
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::process::Command;

    use uuid::Uuid;

    use super::*;
    use crate::media::{probe_media, resolve_binary};
    use crate::model::{Clip, Transition, TransitionType};

    #[test]
    fn preset_dimensions_and_filtergraph_generation() {
        let mut project = Project::new("Export Args Test");
        project.assets.push(MediaAsset {
            id: "a1".into(),
            name: "clip.mp4".into(),
            path: "/tmp/clip.mp4".into(),
            proxy_path: None,
            media_type: MediaType::Video,
            duration_ms: 4_000,
            width: Some(1280),
            height: Some(720),
            fps: Some(30.0),
            has_audio: true,
            waveform_peaks: Vec::new(),
        });

        let mut clip = Clip::new_media("a1", "Shot 1", 500, 3_000);
        clip.transition_in = Some(Transition::new(TransitionType::Crossfade, 500));
        clip.color.saturation = 1.3;
        clip.audio.fade_in_ms = 200;
        project.tracks[0].clips.push(clip);

        let overlay = TextOverlay {
            content: "Hello: 100%!".into(),
            ..TextOverlay::default()
        };
        project.tracks[2]
            .clips
            .push(Clip::new_text("Title", 0, 2_000, overlay));

        let settings = ExportSettings {
            output_path: "/tmp/out.mp4".into(),
            preset: ExportPreset::Vertical9x16,
            codec: ExportCodec::H265,
            ..ExportSettings::default()
        };
        assert_eq!(settings.effective_dimensions(), (1080, 1920));

        let args = build_ffmpeg_export_args(&project, &settings).unwrap();
        assert!(args.contains(&"-y".to_string()));
        assert!(args.contains(&"-progress".to_string()));
        assert!(args.contains(&"pipe:1".to_string()));
        assert!(args.contains(&"libx265".to_string()));

        let fc_idx = args.iter().position(|a| a == "-filter_complex").unwrap();
        let fc = &args[fc_idx + 1];
        assert!(fc.contains("fade=t=in:st=0:d=0.500:alpha=1"));
        assert!(fc.contains("eq=brightness=0.000:contrast=1.000:saturation=1.300"));
        assert!(fc.contains("drawtext="));
        assert!(fc.contains("Hello\\: 100\\%!"));
        assert!(fc.contains("adelay=500|500"));
    }

    #[test]
    fn real_ffmpeg_multitrack_export_renders_valid_mp4() {
        let ffmpeg = resolve_binary("ffmpeg");
        let work_dir = std::env::temp_dir().join(format!("splice_export_test_{}", Uuid::new_v4()));
        fs::create_dir_all(&work_dir).unwrap();

        let src_video = work_dir.join("input_video.mp4");
        let src_audio = work_dir.join("input_audio.wav");
        let out_mp4 = work_dir.join("exported.mp4");

        // Create 2s synthetic video (320x180, 30fps, with 440Hz audio)
        let st1 = Command::new(&ffmpeg)
            .args([
                "-y",
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=c=red:s=320x180:r=30:d=2",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=2:sample_rate=48000",
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-shortest",
            ])
            .arg(&src_video)
            .status()
            .expect("ffmpeg should run");
        assert!(st1.success(), "failed to create synthetic source video");

        // Create 1s synthetic standalone audio track (880Hz)
        let st2 = Command::new(&ffmpeg)
            .args([
                "-y",
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=880:duration=1:sample_rate=48000",
            ])
            .arg(&src_audio)
            .status()
            .expect("ffmpeg should run");
        assert!(st2.success(), "failed to create synthetic source audio");

        let mut video_asset = probe_media(&src_video).unwrap();
        video_asset.id = "vid-asset".into();
        let mut audio_asset = probe_media(&src_audio).unwrap();
        audio_asset.id = "aud-asset".into();
        assert_eq!(audio_asset.media_type, MediaType::Audio);

        let mut project = Project::new("E2E Export");
        project.assets.push(video_asset);
        project.assets.push(audio_asset);

        let mut vclip = Clip::new_media("vid-asset", "Main Video", 0, 2_000);
        vclip.transition_in = Some(Transition::new(TransitionType::Crossfade, 300));
        vclip.transition_out = Some(Transition::new(TransitionType::Dissolve, 300));
        project.tracks[0].clips.push(vclip);

        let mut aclip = Clip::new_media("aud-asset", "BGM", 500, 1_000);
        aclip.audio.volume = 0.5;
        aclip.audio.fade_in_ms = 100;
        project.tracks[1].clips.push(aclip);

        let overlay = TextOverlay {
            content: "Splice Export".into(),
            font_size: 24.0,
            ..TextOverlay::default()
        };
        project.tracks[2]
            .clips
            .push(Clip::new_text("Title", 200, 1_500, overlay));

        let settings = ExportSettings {
            output_path: out_mp4.to_string_lossy().to_string(),
            preset: ExportPreset::Custom,
            width: 320,
            height: 180,
            fps: 30.0,
            codec: ExportCodec::H264,
            crf: 26,
            audio_bitrate_kbps: 128,
        };

        let args = build_ffmpeg_export_args(&project, &settings).unwrap();
        let output = Command::new(&ffmpeg)
            .args(&args)
            .output()
            .expect("ffmpeg export should run");

        assert!(
            output.status.success(),
            "ffmpeg export failed:\nstderr: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(out_mp4.is_file());

        let probed = probe_media(&out_mp4).expect("exported mp4 should be valid");
        assert_eq!(probed.media_type, MediaType::Video);
        assert_eq!(probed.width, Some(320));
        assert_eq!(probed.height, Some(180));
        assert!(probed.has_audio);
        assert!(
            (1800..=2200).contains(&probed.duration_ms),
            "unexpected exported duration: {}ms",
            probed.duration_ms
        );

        let _ = fs::remove_dir_all(&work_dir);
    }
}
