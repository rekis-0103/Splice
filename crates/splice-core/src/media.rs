use std::collections::hash_map::DefaultHasher;
use std::fs;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde::Deserialize;
use uuid::Uuid;

use crate::error::{Result, SpliceError};
use crate::model::{AudioLevelBucket, MediaAsset, MediaType, SilenceSegment};

const FLOOR_DB: f32 = -96.0;
const WAVEFORM_SAMPLE_RATE: u32 = 8_000;

/// Resolve the path to an external binary (`ffmpeg` or `ffprobe`).
///
/// Checks:
/// 1. `SPLICE_<UPPER>_PATH` or `<UPPER>_PATH` environment variables
/// 2. `PATH`
/// 3. On Windows, common WinGet (`Gyan.FFmpeg`) install locations
pub fn resolve_binary(name: &str) -> PathBuf {
    let upper = name.to_ascii_uppercase();
    for env_key in [format!("SPLICE_{upper}_PATH"), format!("{upper}_PATH")] {
        if let Ok(val) = std::env::var(&env_key) {
            let p = PathBuf::from(val);
            if p.is_file() {
                return p;
            }
        }
    }

    let exe_name = if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_string()
    };

    if let Ok(path_var) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let candidate = dir.join(&exe_name);
            if candidate.is_file() {
                return candidate;
            }
        }
    }

    #[cfg(windows)]
    {
        if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
            let links = PathBuf::from(&local_app_data)
                .join("Microsoft")
                .join("WinGet")
                .join("Links")
                .join(&exe_name);
            if links.is_file() {
                return links;
            }

            let packages = PathBuf::from(&local_app_data)
                .join("Microsoft")
                .join("WinGet")
                .join("Packages");
            if let Ok(entries) = fs::read_dir(&packages) {
                for entry in entries.flatten() {
                    let pkg_name = entry.file_name().to_string_lossy().to_ascii_lowercase();
                    if pkg_name.contains("ffmpeg") {
                        if let Some(found) = find_file_recursive(&entry.path(), &exe_name, 3) {
                            return found;
                        }
                    }
                }
            }
        }
    }

    PathBuf::from(exe_name)
}

#[cfg(windows)]
fn find_file_recursive(dir: &Path, target_name: &str, depth: usize) -> Option<PathBuf> {
    if depth == 0 {
        return None;
    }
    let entries = fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_file() {
            if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                if name.eq_ignore_ascii_case(target_name) {
                    return Some(path);
                }
            }
        } else if path.is_dir() {
            if let Some(found) = find_file_recursive(&path, target_name, depth - 1) {
                return Some(found);
            }
        }
    }
    None
}

#[derive(Debug, Deserialize)]
struct FfprobeOutput {
    #[serde(default)]
    streams: Vec<FfprobeStream>,
    format: Option<FfprobeFormat>,
}

#[derive(Debug, Deserialize)]
struct FfprobeDisposition {
    #[serde(default)]
    attached_pic: i32,
}

#[derive(Debug, Deserialize)]
struct FfprobeStream {
    codec_type: Option<String>,
    codec_name: Option<String>,
    width: Option<u32>,
    height: Option<u32>,
    avg_frame_rate: Option<String>,
    r_frame_rate: Option<String>,
    duration: Option<String>,
    nb_frames: Option<String>,
    #[serde(default)]
    disposition: Option<FfprobeDisposition>,
}

#[derive(Debug, Deserialize)]
struct FfprobeFormat {
    duration: Option<String>,
    format_name: Option<String>,
}

fn parse_fraction(raw: &str) -> Option<f64> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed == "0/0" || trimmed == "N/A" {
        return None;
    }
    if let Some((num_s, den_s)) = trimmed.split_once('/') {
        let num: f64 = num_s.parse().ok()?;
        let den: f64 = den_s.parse().ok()?;
        if den > 0.0 && num > 0.0 {
            Some(num / den)
        } else {
            None
        }
    } else {
        let val: f64 = trimmed.parse().ok()?;
        if val > 0.0 {
            Some(val)
        } else {
            None
        }
    }
}

fn is_image_extension(path: &Path) -> bool {
    let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
        return false;
    };
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "png" | "jpg" | "jpeg" | "webp" | "bmp" | "gif" | "tiff" | "tif"
    )
}

fn is_audio_extension(path: &Path) -> bool {
    let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
        return false;
    };
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "mp3" | "m4a" | "flac" | "wav" | "ogg" | "aac"
    )
}

fn is_attached_pic(stream: &FfprobeStream) -> bool {
    stream
        .disposition
        .as_ref()
        .is_some_and(|d| d.attached_pic == 1)
}

/// Probe a media file via `ffprobe` and construct a `MediaAsset`.
pub fn probe_media(path: &Path) -> Result<MediaAsset> {
    if !path.exists() {
        return Err(SpliceError::MediaError(format!(
            "media file does not exist: {}",
            path.display()
        )));
    }

    let ffprobe = resolve_binary("ffprobe");
    let output = Command::new(&ffprobe)
        .args([
            "-v",
            "quiet",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
        ])
        .arg(path)
        .output()
        .map_err(|e| {
            SpliceError::MediaError(format!(
                "failed to execute ffprobe ({}): {e}",
                ffprobe.display()
            ))
        })?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(SpliceError::MediaError(format!(
            "ffprobe failed for {}: {}",
            path.display(),
            stderr.trim()
        )));
    }

    let parsed: FfprobeOutput = serde_json::from_slice(&output.stdout)?;
    classify_ffprobe_output(path, &parsed)
}

fn classify_ffprobe_output(path: &Path, parsed: &FfprobeOutput) -> Result<MediaAsset> {
    let video_stream = parsed
        .streams
        .iter()
        .find(|s| s.codec_type.as_deref() == Some("video") && !is_attached_pic(s));
    let audio_stream = parsed
        .streams
        .iter()
        .find(|s| s.codec_type.as_deref() == Some("audio"));

    let has_audio = audio_stream.is_some();

    let format_name = parsed
        .format
        .as_ref()
        .and_then(|f| f.format_name.as_deref())
        .unwrap_or("");
    let is_image_codec = video_stream
        .and_then(|v| v.codec_name.as_deref())
        .is_some_and(|c| matches!(c, "png" | "mjpeg" | "webp" | "bmp" | "tiff"));
    let single_frame = video_stream
        .and_then(|v| v.nb_frames.as_deref())
        .is_some_and(|n| n == "1");

    let force_audio = is_audio_extension(path);

    let media_type = if force_audio && has_audio {
        MediaType::Audio
    } else if video_stream.is_some() {
        if !has_audio
            && (is_image_extension(path)
                || format_name.contains("image2")
                || format_name.contains("png_pipe")
                || format_name.contains("jpeg_pipe")
                || (is_image_codec && single_frame))
        {
            MediaType::Image
        } else {
            MediaType::Video
        }
    } else if has_audio {
        MediaType::Audio
    } else {
        return Err(SpliceError::MediaError(format!(
            "no supported audio or video streams found in {}",
            path.display()
        )));
    };

    let duration_sec = parsed
        .format
        .as_ref()
        .and_then(|f| f.duration.as_deref())
        .and_then(|d| d.parse::<f64>().ok())
        .or_else(|| {
            video_stream
                .and_then(|s| s.duration.as_deref())
                .and_then(|d| d.parse::<f64>().ok())
        })
        .or_else(|| {
            audio_stream
                .and_then(|s| s.duration.as_deref())
                .and_then(|d| d.parse::<f64>().ok())
        });

    let duration_ms = match (media_type, duration_sec) {
        (MediaType::Image, _) => 5_000,
        (_, Some(sec)) if sec.is_finite() && sec > 0.0 => (sec * 1000.0).round() as u64,
        _ => 0,
    };

    let (width, height, fps) = if media_type == MediaType::Audio {
        (None, None, None)
    } else {
        let w = video_stream.and_then(|s| s.width);
        let h = video_stream.and_then(|s| s.height);
        let f = if media_type == MediaType::Video {
            video_stream.and_then(|s| {
                s.avg_frame_rate
                    .as_deref()
                    .and_then(parse_fraction)
                    .or_else(|| s.r_frame_rate.as_deref().and_then(parse_fraction))
            })
        } else {
            None
        };
        (w, h, f)
    };

    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("Untitled")
        .to_string();

    Ok(MediaAsset {
        id: Uuid::new_v4().to_string(),
        name,
        path: path.to_string_lossy().to_string(),
        proxy_path: None,
        media_type,
        duration_ms,
        width,
        height,
        fps,
        has_audio,
        waveform_peaks: Vec::new(),
    })
}

fn decode_pcm_f32le_bytes(bytes: &[u8]) -> Vec<f32> {
    let mut samples = Vec::with_capacity(bytes.len() / 4);
    for chunk in bytes.chunks_exact(4) {
        let val = f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
        samples.push(if val.is_finite() { val } else { 0.0 });
    }
    samples
}

/// Extract normalized waveform peak amplitudes (`0.0..=1.0`) using FFmpeg `f32le` PCM pipe.
pub fn extract_waveform_peaks(path: &Path, num_buckets: usize) -> Result<Vec<f32>> {
    if num_buckets == 0 {
        return Ok(Vec::new());
    }
    if !path.exists() {
        return Err(SpliceError::MediaError(format!(
            "media file does not exist: {}",
            path.display()
        )));
    }

    let ffmpeg = resolve_binary("ffmpeg");
    let output = Command::new(&ffmpeg)
        .args(["-v", "error", "-i"])
        .arg(path)
        .args([
            "-vn",
            "-ac",
            "1",
            "-ar",
            &WAVEFORM_SAMPLE_RATE.to_string(),
            "-f",
            "f32le",
            "pipe:1",
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| {
            SpliceError::MediaError(format!(
                "failed to execute ffmpeg ({}): {e}",
                ffmpeg.display()
            ))
        })?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(SpliceError::MediaError(format!(
            "ffmpeg waveform extraction failed: {}",
            stderr.trim()
        )));
    }

    let samples = decode_pcm_f32le_bytes(&output.stdout);
    if samples.is_empty() {
        return Ok(vec![0.0; num_buckets]);
    }

    let mut peaks = vec![0.0f32; num_buckets];
    let total = samples.len();
    for (b, peak_slot) in peaks.iter_mut().enumerate() {
        let start = (b * total) / num_buckets;
        let end = (((b + 1) * total) / num_buckets).max(start + 1).min(total);
        let mut max_amp = 0.0f32;
        for &s in &samples[start..end] {
            let a = s.abs();
            if a > max_amp {
                max_amp = a;
            }
        }
        *peak_slot = max_amp.clamp(0.0, 1.0);
    }

    Ok(peaks)
}

/// Detect silent segments in an audio/video file using FFmpeg's `silencedetect` filter.
pub fn detect_silence(
    path: &Path,
    threshold_db: f32,
    min_duration_ms: u64,
) -> Result<Vec<SilenceSegment>> {
    if !path.exists() {
        return Err(SpliceError::MediaError(format!(
            "media file does not exist: {}",
            path.display()
        )));
    }

    let min_dur_sec = (min_duration_ms as f64) / 1000.0;
    let filter = format!("silencedetect=noise={threshold_db:.1}dB:d={min_dur_sec:.3}");

    let ffmpeg = resolve_binary("ffmpeg");
    let output = Command::new(&ffmpeg)
        .args(["-v", "info", "-i"])
        .arg(path)
        .args(["-vn", "-af", &filter, "-f", "null", "-"])
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| {
            SpliceError::MediaError(format!(
                "failed to execute ffmpeg ({}): {e}",
                ffmpeg.display()
            ))
        })?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(SpliceError::MediaError(format!(
            "ffmpeg silencedetect failed: {}",
            stderr.trim()
        )));
    }

    let stderr = String::from_utf8_lossy(&output.stderr);
    let mut segments = parse_silencedetect_stderr(&stderr);

    // If a trailing silence_start never received a silence_end, close it with probed duration
    if let Some(open_start) = find_unclosed_silence_start(&stderr) {
        if let Ok(asset) = probe_media(path) {
            if asset.duration_ms > open_start {
                let dur = asset.duration_ms - open_start;
                if dur >= min_duration_ms {
                    segments.push(SilenceSegment {
                        start_ms: open_start,
                        end_ms: asset.duration_ms,
                        duration_ms: dur,
                    });
                }
            }
        }
    }

    Ok(segments)
}

fn parse_silencedetect_stderr(stderr: &str) -> Vec<SilenceSegment> {
    let mut segments = Vec::new();
    let mut current_start: Option<u64> = None;

    for line in stderr.lines() {
        if let Some(rest) = line.split("silence_start:").nth(1) {
            if let Some(token) = rest.split_whitespace().next() {
                if let Ok(sec) = token.parse::<f64>() {
                    current_start = Some((sec.max(0.0) * 1000.0).round() as u64);
                }
            }
        } else if let Some(rest) = line.split("silence_end:").nth(1) {
            let end_token = rest.split_whitespace().next().unwrap_or("");
            let dur_token = line
                .split("silence_duration:")
                .nth(1)
                .and_then(|r| r.split_whitespace().next());

            if let Ok(end_sec) = end_token.parse::<f64>() {
                let end_ms = (end_sec.max(0.0) * 1000.0).round() as u64;
                let duration_ms = dur_token
                    .and_then(|t| t.parse::<f64>().ok())
                    .map(|d| (d.max(0.0) * 1000.0).round() as u64)
                    .unwrap_or_else(|| end_ms.saturating_sub(current_start.unwrap_or(end_ms)));
                let start_ms = current_start
                    .take()
                    .unwrap_or_else(|| end_ms.saturating_sub(duration_ms));
                segments.push(SilenceSegment {
                    start_ms,
                    end_ms,
                    duration_ms,
                });
            }
        }
    }

    segments
}

fn find_unclosed_silence_start(stderr: &str) -> Option<u64> {
    let mut open_start: Option<u64> = None;
    for line in stderr.lines() {
        if let Some(rest) = line.split("silence_start:").nth(1) {
            if let Some(token) = rest.split_whitespace().next() {
                if let Ok(sec) = token.parse::<f64>() {
                    open_start = Some((sec.max(0.0) * 1000.0).round() as u64);
                }
            }
        } else if line.contains("silence_end:") {
            open_start = None;
        }
    }
    open_start
}

fn amp_to_db(amp: f32) -> f32 {
    if amp <= 0.0 {
        FLOOR_DB
    } else {
        (20.0 * amp.log10()).max(FLOOR_DB)
    }
}

/// Compute per-bucket RMS dB and Peak dB audio levels over `[start_ms, end_ms]`.
pub fn compute_audio_levels(
    path: &Path,
    start_ms: u64,
    end_ms: u64,
    buckets: usize,
) -> Result<Vec<AudioLevelBucket>> {
    if buckets == 0 {
        return Ok(Vec::new());
    }
    if end_ms <= start_ms {
        return Err(SpliceError::InvalidOperation(format!(
            "end_ms ({end_ms}) must be greater than start_ms ({start_ms})"
        )));
    }
    if !path.exists() {
        return Err(SpliceError::MediaError(format!(
            "media file does not exist: {}",
            path.display()
        )));
    }

    let start_sec = format!("{:.3}", (start_ms as f64) / 1000.0);
    let duration_sec = format!("{:.3}", ((end_ms - start_ms) as f64) / 1000.0);

    let ffmpeg = resolve_binary("ffmpeg");
    let output = Command::new(&ffmpeg)
        .args(["-v", "error", "-ss", &start_sec, "-t", &duration_sec, "-i"])
        .arg(path)
        .args([
            "-vn",
            "-ac",
            "1",
            "-ar",
            &WAVEFORM_SAMPLE_RATE.to_string(),
            "-f",
            "f32le",
            "pipe:1",
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| {
            SpliceError::MediaError(format!(
                "failed to execute ffmpeg ({}): {e}",
                ffmpeg.display()
            ))
        })?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(SpliceError::MediaError(format!(
            "ffmpeg audio level computation failed: {}",
            stderr.trim()
        )));
    }

    let samples = decode_pcm_f32le_bytes(&output.stdout);
    let span_ms = end_ms - start_ms;
    let total = samples.len();

    let mut result = Vec::with_capacity(buckets);
    for b in 0..buckets {
        let b_start_ms = start_ms + (span_ms * (b as u64)) / (buckets as u64);
        let b_end_ms = start_ms + (span_ms * ((b + 1) as u64)) / (buckets as u64);

        if total == 0 {
            result.push(AudioLevelBucket {
                start_ms: b_start_ms,
                end_ms: b_end_ms,
                rms_db: FLOOR_DB,
                peak_db: FLOOR_DB,
            });
            continue;
        }

        let s_start = (b * total) / buckets;
        let s_end = (((b + 1) * total) / buckets).max(s_start + 1).min(total);
        let slice = &samples[s_start..s_end];

        let mut sum_sq = 0.0f64;
        let mut peak = 0.0f32;
        for &s in slice {
            let a = s.abs();
            if a > peak {
                peak = a;
            }
            sum_sq += (s as f64) * (s as f64);
        }
        let rms = (sum_sq / (slice.len().max(1) as f64)).sqrt() as f32;

        result.push(AudioLevelBucket {
            start_ms: b_start_ms,
            end_ms: b_end_ms,
            rms_db: amp_to_db(rms),
            peak_db: amp_to_db(peak),
        });
    }

    Ok(result)
}

/// Generate a lightweight 540p H.264/AAC editing proxy in `cache_dir`.
pub fn generate_proxy(path: &Path, cache_dir: &Path) -> Result<PathBuf> {
    if !path.exists() {
        return Err(SpliceError::MediaError(format!(
            "media file does not exist: {}",
            path.display()
        )));
    }

    fs::create_dir_all(cache_dir)?;

    let mut hasher = DefaultHasher::new();
    path.to_string_lossy().hash(&mut hasher);
    if let Ok(meta) = fs::metadata(path) {
        meta.len().hash(&mut hasher);
    }
    let hash = hasher.finish();

    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("media");
    let out_path = cache_dir.join(format!("{stem}_{hash:016x}_proxy.mp4"));

    if out_path.is_file() && fs::metadata(&out_path).is_ok_and(|m| m.len() > 0) {
        return Ok(out_path);
    }

    let ffmpeg = resolve_binary("ffmpeg");
    let output = Command::new(&ffmpeg)
        .args(["-y", "-v", "error", "-i"])
        .arg(path)
        .args([
            "-vf",
            "scale=-2:540",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "28",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-movflags",
            "+faststart",
        ])
        .arg(&out_path)
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| {
            SpliceError::MediaError(format!(
                "failed to execute ffmpeg ({}): {e}",
                ffmpeg.display()
            ))
        })?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let _ = fs::remove_file(&out_path);
        return Err(SpliceError::MediaError(format!(
            "ffmpeg proxy generation failed: {}",
            stderr.trim()
        )));
    }

    Ok(out_path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mp3_with_attached_pic_cover_art_classifies_as_audio() {
        let json = r#"{
            "streams": [
                {
                    "codec_type": "audio",
                    "codec_name": "mp3",
                    "duration": "12.5"
                },
                {
                    "codec_type": "video",
                    "codec_name": "mjpeg",
                    "width": 600,
                    "height": 600,
                    "avg_frame_rate": "90000/1",
                    "disposition": { "attached_pic": 1 }
                }
            ],
            "format": {
                "duration": "12.5",
                "format_name": "mp3"
            }
        }"#;
        let parsed: FfprobeOutput = serde_json::from_str(json).unwrap();
        let asset = classify_ffprobe_output(Path::new("song.mp3"), &parsed).unwrap();
        assert_eq!(asset.media_type, MediaType::Audio);
        assert!(asset.has_audio);
        assert_eq!(asset.width, None);
        assert_eq!(asset.height, None);
        assert_eq!(asset.fps, None);
        assert_eq!(asset.duration_ms, 12_500);

        // Also test attached_pic on a non-audio extension (e.g. .bin)
        let asset2 = classify_ffprobe_output(Path::new("track.bin"), &parsed).unwrap();
        assert_eq!(asset2.media_type, MediaType::Audio);
        assert_eq!(asset2.width, None);
    }

    #[test]
    fn parse_silencedetect_lines() {
        let sample = "\
[silencedetect @ 0x1] silence_start: 1.002
[silencedetect @ 0x1] silence_end: 2.504 | silence_duration: 1.502
[silencedetect @ 0x1] silence_start: 4.000
[silencedetect @ 0x1] silence_end: 5.000 | silence_duration: 1.000
";
        let segs = parse_silencedetect_stderr(sample);
        assert_eq!(segs.len(), 2);
        assert_eq!(segs[0].start_ms, 1002);
        assert_eq!(segs[0].end_ms, 2504);
        assert_eq!(segs[0].duration_ms, 1502);
        assert_eq!(segs[1].start_ms, 4000);
        assert_eq!(segs[1].end_ms, 5000);
    }

    #[test]
    fn synthetic_ffmpeg_probe_waveform_silence_levels_and_proxy() {
        let ffmpeg = resolve_binary("ffmpeg");
        let check = Command::new(&ffmpeg).arg("-version").output();
        if check.is_err() || !check.unwrap().status.success() {
            panic!("ffmpeg binary not found at {}", ffmpeg.display());
        }

        let work_dir = std::env::temp_dir().join(format!("splice_media_test_{}", Uuid::new_v4()));
        fs::create_dir_all(&work_dir).unwrap();
        let test_mp4 = work_dir.join("synthetic.mp4");

        // Build a 3-second synthetic video (320x180 @ 30fps) with:
        // 0..1s: 440Hz tone (loud)
        // 1..2s: silence
        // 2..3s: 880Hz tone (loud)
        let status = Command::new(&ffmpeg)
            .args([
                "-y",
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=c=blue:s=320x180:r=30:d=3",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=1:sample_rate=48000",
                "-f",
                "lavfi",
                "-i",
                "anullsrc=r=48000:cl=mono:d=1",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=880:duration=1:sample_rate=48000",
                "-filter_complex",
                "[1:a][2:a][3:a]concat=n=3:v=0:a=1[aout]",
                "-map",
                "0:v",
                "-map",
                "[aout]",
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-shortest",
            ])
            .arg(&test_mp4)
            .status()
            .expect("ffmpeg should run");
        assert!(status.success(), "failed to generate synthetic test mp4");

        // 1. probe_media
        let asset = probe_media(&test_mp4).expect("probe_media should succeed");
        assert_eq!(asset.media_type, MediaType::Video);
        assert_eq!(asset.width, Some(320));
        assert_eq!(asset.height, Some(180));
        assert!(asset.has_audio);
        assert!(
            (2800..=3200).contains(&asset.duration_ms),
            "unexpected duration: {}ms",
            asset.duration_ms
        );
        assert!(asset.fps.is_some_and(|f| (29.0..=31.0).contains(&f)));

        // 2. extract_waveform_peaks
        let peaks = extract_waveform_peaks(&test_mp4, 30).expect("waveform should succeed");
        assert_eq!(peaks.len(), 30);
        let first_third_max = peaks[0..9].iter().copied().fold(0.0f32, f32::max);
        let middle_third_max = peaks[11..19].iter().copied().fold(0.0f32, f32::max);
        let last_third_max = peaks[21..30].iter().copied().fold(0.0f32, f32::max);
        assert!(
            first_third_max > 0.08,
            "expected loud first second, got {first_third_max}"
        );
        assert!(
            middle_third_max < 0.02,
            "expected quiet middle second, got {middle_third_max}"
        );
        assert!(
            last_third_max > 0.08,
            "expected loud third second, got {last_third_max}"
        );

        // 3. detect_silence
        let silences = detect_silence(&test_mp4, -35.0, 400).expect("detect_silence should succeed");
        assert!(
            !silences.is_empty(),
            "expected at least one silent segment in middle second"
        );
        let mid_silence = silences
            .iter()
            .find(|s| s.start_ms >= 800 && s.end_ms <= 2200)
            .expect("expected silence around 1000..2000ms");
        assert!(mid_silence.duration_ms >= 700);

        // 4. compute_audio_levels
        let levels =
            compute_audio_levels(&test_mp4, 0, 3000, 3).expect("compute_audio_levels should work");
        assert_eq!(levels.len(), 3);
        assert!(levels[0].rms_db > -25.0, "bucket 0 should be loud: {:?}", levels[0]);
        assert!(levels[1].rms_db < -40.0, "bucket 1 should be silent: {:?}", levels[1]);
        assert!(levels[2].rms_db > -25.0, "bucket 2 should be loud: {:?}", levels[2]);

        // 5. generate_proxy
        let proxy_dir = work_dir.join("proxies");
        let proxy_path = generate_proxy(&test_mp4, &proxy_dir).expect("proxy generation should work");
        assert!(proxy_path.is_file());
        let proxy_asset = probe_media(&proxy_path).expect("proxy should be valid media");
        assert_eq!(proxy_asset.height, Some(540));

        let _ = fs::remove_dir_all(&work_dir);
    }
}
