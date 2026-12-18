use serde::{Deserialize, Serialize};

use crate::error::{Result, SpliceError};
use crate::model::{Project, TrackType};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SrtCue {
    pub index: usize,
    pub start_ms: u64,
    pub end_ms: u64,
    pub text: String,
}

/// Parse an SRT timestamp (`HH:MM:SS,mmm` or `HH:MM:SS.mmm`) into milliseconds.
pub fn parse_srt_timestamp(raw: &str) -> Result<u64> {
    let trimmed = raw.trim();
    let (hms, ms_str) = trimmed
        .split_once(',')
        .or_else(|| trimmed.split_once('.'))
        .ok_or_else(|| {
            SpliceError::SrtParseError(format!("missing millisecond separator in '{trimmed}'"))
        })?;

    let parts: Vec<&str> = hms.split(':').collect();
    if parts.len() != 3 {
        return Err(SpliceError::SrtParseError(format!(
            "expected HH:MM:SS in '{trimmed}'"
        )));
    }

    let hours: u64 = parts[0]
        .trim()
        .parse()
        .map_err(|_| SpliceError::SrtParseError(format!("invalid hours in '{trimmed}'")))?;
    let minutes: u64 = parts[1]
        .trim()
        .parse()
        .map_err(|_| SpliceError::SrtParseError(format!("invalid minutes in '{trimmed}'")))?;
    let seconds: u64 = parts[2]
        .trim()
        .parse()
        .map_err(|_| SpliceError::SrtParseError(format!("invalid seconds in '{trimmed}'")))?;

    if minutes >= 60 || seconds >= 60 {
        return Err(SpliceError::SrtParseError(format!(
            "minutes or seconds out of range in '{trimmed}'"
        )));
    }

    let ms_digits = ms_str.trim();
    let millis: u64 = match ms_digits.len() {
        1 => ms_digits
            .parse::<u64>()
            .map(|v| v * 100)
            .map_err(|_| SpliceError::SrtParseError(format!("invalid ms in '{trimmed}'")))?,
        2 => ms_digits
            .parse::<u64>()
            .map(|v| v * 10)
            .map_err(|_| SpliceError::SrtParseError(format!("invalid ms in '{trimmed}'")))?,
        3 => ms_digits
            .parse::<u64>()
            .map_err(|_| SpliceError::SrtParseError(format!("invalid ms in '{trimmed}'")))?,
        _ => {
            return Err(SpliceError::SrtParseError(format!(
                "invalid millisecond precision in '{trimmed}'"
            )))
        }
    };

    Ok((hours * 3600 + minutes * 60 + seconds) * 1000 + millis)
}

/// Format milliseconds into standard SRT timestamp `HH:MM:SS,mmm`.
pub fn format_srt_timestamp(ms: u64) -> String {
    let millis = ms % 1000;
    let total_seconds = ms / 1000;
    let seconds = total_seconds % 60;
    let total_minutes = total_seconds / 60;
    let minutes = total_minutes % 60;
    let hours = total_minutes / 60;
    format!("{hours:02}:{minutes:02}:{seconds:02},{millis:03}")
}

/// Parse an SRT subtitle document into a list of `SrtCue`.
pub fn parse_srt(input: &str) -> Result<Vec<SrtCue>> {
    let cleaned = input.strip_prefix('\u{feff}').unwrap_or(input);
    let normalized = cleaned.replace("\r\n", "\n").replace('\r', "\n");

    let mut cues = Vec::new();
    let mut blocks: Vec<Vec<&str>> = Vec::new();
    let mut current_block: Vec<&str> = Vec::new();

    for line in normalized.lines() {
        if line.trim().is_empty() {
            if !current_block.is_empty() {
                blocks.push(std::mem::take(&mut current_block));
            }
        } else {
            current_block.push(line);
        }
    }
    if !current_block.is_empty() {
        blocks.push(current_block);
    }

    for (block_idx, block) in blocks.into_iter().enumerate() {
        let mut cursor = 0usize;
        let parsed_index = if let Ok(num) = block[0].trim().parse::<usize>() {
            cursor = 1;
            num
        } else {
            block_idx + 1
        };

        if cursor >= block.len() {
            return Err(SpliceError::SrtParseError(format!(
                "block {} missing timestamp line",
                block_idx + 1
            )));
        }

        let time_line = block[cursor];
        let (start_raw, end_raw) = time_line.split_once("-->").ok_or_else(|| {
            SpliceError::SrtParseError(format!(
                "block {} invalid timestamp range: '{}'",
                block_idx + 1,
                time_line
            ))
        })?;

        let start_ms = parse_srt_timestamp(start_raw)?;
        // Strip optional positioning metadata after the end timestamp (e.g. "00:00:02,000 X1:0")
        let end_token = end_raw.split_whitespace().next().unwrap_or("");
        let end_ms = parse_srt_timestamp(end_token)?;

        if end_ms < start_ms {
            return Err(SpliceError::SrtParseError(format!(
                "block {} end timestamp ({end_ms}ms) precedes start ({start_ms}ms)",
                block_idx + 1
            )));
        }

        let text = if cursor + 1 < block.len() {
            block[cursor + 1..].join("\n")
        } else {
            String::new()
        };

        cues.push(SrtCue {
            index: parsed_index,
            start_ms,
            end_ms,
            text,
        });
    }

    Ok(cues)
}

/// Export a slice of `SrtCue` to standard SRT text format.
pub fn export_srt(cues: &[SrtCue]) -> String {
    let mut out = String::new();
    for (idx, cue) in cues.iter().enumerate() {
        let seq = idx + 1;
        out.push_str(&format!(
            "{seq}\n{} --> {}\n{}\n\n",
            format_srt_timestamp(cue.start_ms),
            format_srt_timestamp(cue.end_ms),
            cue.text
        ));
    }
    out
}

/// Extract `SrtCue`s from text clips in a `Project` (either from a specific track or all text tracks).
pub fn extract_srt_cues(project: &Project, track_id: Option<&str>) -> Vec<SrtCue> {
    let mut items: Vec<(u64, u64, String)> = Vec::new();

    for track in &project.tracks {
        if let Some(tid) = track_id {
            if track.id != tid {
                continue;
            }
        } else if track.track_type != TrackType::Text {
            continue;
        }

        for clip in &track.clips {
            if let Some(overlay) = &clip.text {
                if !overlay.content.trim().is_empty() {
                    items.push((
                        clip.timeline_start_ms,
                        clip.timeline_end_ms(),
                        overlay.content.clone(),
                    ));
                }
            }
        }
    }

    items.sort_by_key(|(start, end, _)| (*start, *end));

    items
        .into_iter()
        .enumerate()
        .map(|(i, (start_ms, end_ms, text))| SrtCue {
            index: i + 1,
            start_ms,
            end_ms,
            text,
        })
        .collect()
}

/// Convenience helper to export SRT directly from a `Project`'s text tracks.
pub fn export_project_srt(project: &Project, track_id: Option<&str>) -> String {
    let cues = extract_srt_cues(project, track_id);
    export_srt(&cues)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Clip, TextOverlay};

    #[test]
    fn roundtrip_srt_parse_and_export() {
        let sample = "\u{feff}1\r\n00:00:00,500 --> 00:00:02,250\r\nHello, Splice!\r\nSecond line\r\n\r\n2\r\n00:01:05.100 --> 00:01:08.000\r\nAI-native editing.\r\n";
        let cues = parse_srt(sample).expect("parse should succeed");
        assert_eq!(cues.len(), 2);
        assert_eq!(cues[0].start_ms, 500);
        assert_eq!(cues[0].end_ms, 2250);
        assert_eq!(cues[0].text, "Hello, Splice!\nSecond line");
        assert_eq!(cues[1].start_ms, 65_100);
        assert_eq!(cues[1].end_ms, 68_000);

        let exported = export_srt(&cues);
        let reparsed = parse_srt(&exported).expect("reparse should succeed");
        assert_eq!(reparsed, cues);
    }

    #[test]
    fn extract_srt_from_project_text_tracks() {
        let mut project = Project::new("Subtitles Test");
        let text_track = project
            .tracks
            .iter_mut()
            .find(|t| t.track_type == TrackType::Text)
            .unwrap();

        let overlay1 = TextOverlay {
            content: "Second".to_string(),
            ..TextOverlay::default()
        };
        text_track
            .clips
            .push(Clip::new_text("Sub 2", 3000, 1500, overlay1));

        let overlay2 = TextOverlay {
            content: "First".to_string(),
            ..TextOverlay::default()
        };
        text_track
            .clips
            .push(Clip::new_text("Sub 1", 500, 1500, overlay2));

        let cues = extract_srt_cues(&project, None);
        assert_eq!(cues.len(), 2);
        assert_eq!(cues[0].index, 1);
        assert_eq!(cues[0].text, "First");
        assert_eq!(cues[0].start_ms, 500);
        assert_eq!(cues[0].end_ms, 2000);
        assert_eq!(cues[1].index, 2);
        assert_eq!(cues[1].text, "Second");
    }

    #[test]
    fn rejects_invalid_srt_timestamps() {
        let bad = "1\n00:00:05,000 --> 00:00:02,000\nBackwards\n";
        assert!(parse_srt(bad).is_err());
    }
}
