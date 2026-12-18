import type { Clip, Project } from '../types/splice';

/**
 * Format milliseconds into SMPTE-like timecode `HH:MM:SS.CC` (centiseconds)
 * or frame-based display.
 */
export function formatTimecode(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  const totalSeconds = Math.floor(clamped / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const centiseconds = Math.floor((clamped % 1000) / 10);

  const hh = String(hours).padStart(2, '0');
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  const cc = String(centiseconds).padStart(2, '0');
  return `${hh}:${mm}:${ss}.${cc}`;
}

/**
 * Compact duration format e.g. `0:12.4` or `1:04.0`
 */
export function formatDuration(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  const totalSeconds = Math.floor(clamped / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const tenths = Math.floor((clamped % 1000) / 100);
  return `${minutes}:${String(seconds).padStart(2, '0')}.${tenths}`;
}

/**
 * Parse `HH:MM:SS.CC` or `MM:SS.CC` into milliseconds.
 */
export function parseTimecode(input: string): number {
  const trimmed = input.trim();
  const match = trimmed.match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?$/);
  if (!match) return 0;
  const hours = match[1] ? parseInt(match[1], 10) : 0;
  const minutes = parseInt(match[2], 10);
  const seconds = parseInt(match[3], 10);
  const fracRaw = match[4] ?? '0';
  const ms =
    fracRaw.length === 1
      ? parseInt(fracRaw, 10) * 100
      : fracRaw.length === 2
        ? parseInt(fracRaw, 10) * 10
        : parseInt(fracRaw.slice(0, 3), 10);
  return ((hours * 3600 + minutes * 60 + seconds) * 1000) + ms;
}

/**
 * Effective timeline duration of a clip accounting for playback speed.
 */
export function getClipDurationMs(clip: Pick<Clip, 'sourceInMs' | 'sourceOutMs' | 'speed'>): number {
  const speed = clip.speed > 0 ? clip.speed : 1;
  const raw = Math.max(0, clip.sourceOutMs - clip.sourceInMs);
  return Math.max(50, Math.round(raw / speed));
}

export function getClipEndMs(clip: Pick<Clip, 'timelineStartMs' | 'sourceInMs' | 'sourceOutMs' | 'speed'>): number {
  return clip.timelineStartMs + getClipDurationMs(clip);
}

export function getProjectDurationMs(project: Project): number {
  let maxEnd = 0;
  for (const track of project.tracks) {
    for (const clip of track.clips) {
      const end = getClipEndMs(clip);
      if (end > maxEnd) maxEnd = end;
    }
  }
  return maxEnd;
}

export interface SnapResult {
  snappedMs: number;
  snappedTo: number | null;
}

/**
 * Snap a candidate timestamp (in ms) to the nearest snap point within `thresholdMs`.
 */
export function snapTimeMs(
  targetMs: number,
  snapPoints: number[],
  thresholdMs: number
): SnapResult {
  const clamped = Math.max(0, Math.round(targetMs));
  let bestPoint: number | null = null;
  let bestDist = thresholdMs + 1;

  for (const point of snapPoints) {
    const dist = Math.abs(clamped - point);
    if (dist <= thresholdMs && dist < bestDist) {
      bestDist = dist;
      bestPoint = point;
    }
  }

  return {
    snappedMs: bestPoint !== null ? Math.max(0, Math.round(bestPoint)) : clamped,
    snappedTo: bestPoint,
  };
}

/**
 * Collect all timeline snap points (0, playhead, and all other clip start/end edges).
 */
export function collectSnapPoints(
  project: Project,
  excludeClipId?: string
): number[] {
  const points = new Set<number>([0, project.playheadMs]);
  for (const track of project.tracks) {
    for (const clip of track.clips) {
      if (clip.id === excludeClipId) continue;
      points.add(clip.timelineStartMs);
      points.add(getClipEndMs(clip));
    }
  }
  return Array.from(points);
}
