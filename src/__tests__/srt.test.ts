import { describe, expect, it } from 'vitest';
import { exportSrt, extractSrtCuesFromProject, formatSrtTimestamp, parseSrt } from '../utils/srt';
import {
  createEmptyProject,
  defaultAudioSettings,
  defaultColorAdjust,
  defaultTextOverlay,
  defaultTransform,
} from '../types/splice';

describe('SRT parser and exporter', () => {
  it('formats SRT timestamps with comma milliseconds', () => {
    expect(formatSrtTimestamp(0)).toBe('00:00:00,000');
    expect(formatSrtTimestamp(62_345)).toBe('00:01:02,345');
  });

  it('parses multi-line SRT blocks and round-trips cleanly', () => {
    const sample = `1
00:00:01,000 --> 00:00:03,500
Welcome to Splice

2
00:00:04,200 --> 00:00:07,000
AI-assisted video editing
right on your desktop.
`;
    const cues = parseSrt(sample);
    expect(cues).toHaveLength(2);
    expect(cues[0]).toEqual({
      index: 1,
      startMs: 1000,
      endMs: 3500,
      text: 'Welcome to Splice',
    });
    expect(cues[1].text).toBe('AI-assisted video editing\nright on your desktop.');

    const exported = exportSrt(cues);
    expect(parseSrt(exported)).toEqual(cues);
  });

  it('extracts sorted SRT cues from text tracks in a project', () => {
    const project = createEmptyProject();
    const textTrack = project.tracks.find((t) => t.trackType === 'text')!;
    textTrack.clips.push(
      {
        id: 't2',
        assetId: null,
        name: 'Second',
        timelineStartMs: 5000,
        sourceInMs: 0,
        sourceOutMs: 2000,
        speed: 1,
        audio: defaultAudioSettings(),
        text: defaultTextOverlay('Second line'),
        transform: defaultTransform(),
        color: defaultColorAdjust(),
      },
      {
        id: 't1',
        assetId: null,
        name: 'First',
        timelineStartMs: 1000,
        sourceInMs: 0,
        sourceOutMs: 1500,
        speed: 1,
        audio: defaultAudioSettings(),
        text: defaultTextOverlay('First line'),
        transform: defaultTransform(),
        color: defaultColorAdjust(),
      }
    );

    const cues = extractSrtCuesFromProject(project);
    expect(cues).toHaveLength(2);
    expect(cues[0].text).toBe('First line');
    expect(cues[0].startMs).toBe(1000);
    expect(cues[0].endMs).toBe(2500);
    expect(cues[1].text).toBe('Second line');
    expect(cues[1].index).toBe(2);
  });
});
