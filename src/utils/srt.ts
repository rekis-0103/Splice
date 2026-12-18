import type { Project, SrtCue } from '../types/splice';
import { getClipEndMs } from './timecode';

function parseSrtTimestamp(ts: string): number {
  const match = ts.trim().match(/^(\d{2}):(\d{2}):(\d{2})[,.](\d{3})$/);
  if (!match) return 0;
  const hh = parseInt(match[1], 10);
  const mm = parseInt(match[2], 10);
  const ss = parseInt(match[3], 10);
  const ms = parseInt(match[4], 10);
  return ((hh * 3600 + mm * 60 + ss) * 1000) + ms;
}

export function formatSrtTimestamp(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  const totalSec = Math.floor(clamped / 1000);
  const hh = Math.floor(totalSec / 3600);
  const mm = Math.floor((totalSec % 3600) / 60);
  const ss = totalSec % 60;
  const remMs = clamped % 1000;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')},${String(remMs).padStart(3, '0')}`;
}

export function parseSrt(raw: string): SrtCue[] {
  const normalized = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (!normalized) return [];

  const blocks = normalized.split(/\n{2,}/);
  const cues: SrtCue[] = [];

  for (const block of blocks) {
    const lines = block.split('\n').map((l) => l.trimEnd());
    if (lines.length < 2) continue;

    let timeLineIdx = 0;
    let index = cues.length + 1;
    if (/^\d+$/.test(lines[0].trim())) {
      index = parseInt(lines[0].trim(), 10);
      timeLineIdx = 1;
    }

    const timeLine = lines[timeLineIdx];
    if (!timeLine || !timeLine.includes('-->')) continue;

    const [startRaw, endRaw] = timeLine.split('-->').map((s) => s.trim());
    const startMs = parseSrtTimestamp(startRaw);
    const endMs = parseSrtTimestamp(endRaw);
    const text = lines.slice(timeLineIdx + 1).join('\n').trim();

    if (endMs > startMs && text.length > 0) {
      cues.push({ index, startMs, endMs, text });
    }
  }

  return cues;
}

export function exportSrt(cues: SrtCue[]): string {
  const sorted = [...cues].sort((a, b) => a.startMs - b.startMs);
  return sorted
    .map(
      (cue, idx) =>
        `${idx + 1}\n${formatSrtTimestamp(cue.startMs)} --> ${formatSrtTimestamp(cue.endMs)}\n${cue.text}`
    )
    .join('\n\n');
}

export function extractSrtCuesFromProject(project: Project): SrtCue[] {
  const cues: SrtCue[] = [];
  for (const track of project.tracks) {
    if (track.trackType !== 'text') continue;
    for (const clip of track.clips) {
      if (!clip.text?.content) continue;
      cues.push({
        index: cues.length + 1,
        startMs: clip.timelineStartMs,
        endMs: getClipEndMs(clip),
        text: clip.text.content,
      });
    }
  }
  return cues
    .sort((a, b) => a.startMs - b.startMs)
    .map((c, i) => ({ ...c, index: i + 1 }));
}
