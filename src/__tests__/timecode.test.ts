import { describe, expect, it } from 'vitest';
import {
  collectSnapPoints,
  formatDuration,
  formatTimecode,
  getClipDurationMs,
  getClipEndMs,
  parseTimecode,
  snapTimeMs,
} from '../utils/timecode';
import {
  createEmptyProject,
  defaultAudioSettings,
  defaultColorAdjust,
  defaultTransform,
} from '../types/splice';

describe('timecode utilities', () => {
  it('formats milliseconds into HH:MM:SS.CC', () => {
    expect(formatTimecode(0)).toBe('00:00:00.00');
    expect(formatTimecode(1520)).toBe('00:00:01.52');
    expect(formatTimecode(65_040)).toBe('00:01:05.04');
    expect(formatTimecode(3_661_990)).toBe('01:01:01.99');
  });

  it('formats compact durations', () => {
    expect(formatDuration(0)).toBe('0:00.0');
    expect(formatDuration(12_400)).toBe('0:12.4');
    expect(formatDuration(64_000)).toBe('1:04.0');
  });

  it('parses timecode strings back to milliseconds', () => {
    expect(parseTimecode('00:00:01.52')).toBe(1520);
    expect(parseTimecode('01:05.5')).toBe(65_500);
    expect(parseTimecode('01:01:01.250')).toBe(3_661_250);
  });

  it('calculates clip duration accounting for playback speed', () => {
    expect(getClipDurationMs({ sourceInMs: 0, sourceOutMs: 4000, speed: 1 })).toBe(4000);
    expect(getClipDurationMs({ sourceInMs: 0, sourceOutMs: 4000, speed: 2 })).toBe(2000);
    expect(getClipDurationMs({ sourceInMs: 1000, sourceOutMs: 3000, speed: 0.5 })).toBe(4000);
    expect(
      getClipEndMs({ timelineStartMs: 1500, sourceInMs: 0, sourceOutMs: 3000, speed: 1.5 })
    ).toBe(3500);
  });

  it('snaps timestamps within threshold and leaves distant timestamps unchanged', () => {
    const points = [0, 2000, 5000, 8500];
    expect(snapTimeMs(1960, points, 100)).toEqual({ snappedMs: 2000, snappedTo: 2000 });
    expect(snapTimeMs(5080, points, 100)).toEqual({ snappedMs: 5000, snappedTo: 5000 });
    expect(snapTimeMs(3200, points, 100)).toEqual({ snappedMs: 3200, snappedTo: null });
  });

  it('collects snap points from playhead and other clip edges', () => {
    const project = createEmptyProject();
    project.playheadMs = 1500;
    project.tracks[0].clips.push(
      {
        id: 'c1',
        assetId: null,
        name: 'A',
        timelineStartMs: 1000,
        sourceInMs: 0,
        sourceOutMs: 3000,
        speed: 1,
        audio: defaultAudioSettings(),
        text: null,
        transform: defaultTransform(),
        color: defaultColorAdjust(),
      },
      {
        id: 'c2',
        assetId: null,
        name: 'B',
        timelineStartMs: 5000,
        sourceInMs: 0,
        sourceOutMs: 2000,
        speed: 1,
        audio: defaultAudioSettings(),
        text: null,
        transform: defaultTransform(),
        color: defaultColorAdjust(),
      }
    );

    const pts = collectSnapPoints(project, 'c2');
    expect(pts).toContain(0);
    expect(pts).toContain(1500);
    expect(pts).toContain(1000);
    expect(pts).toContain(4000);
    expect(pts).not.toContain(5000);
  });
});
