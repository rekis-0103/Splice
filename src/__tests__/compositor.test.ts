import { describe, expect, it } from 'vitest';
import {
  computeClipGainAtTime,
  getActiveAudibleClipsAtTime,
  getActiveClipsAtTime,
} from '../utils/compositor';
import {
  createEmptyProject,
  defaultAudioSettings,
  defaultColorAdjust,
  defaultTextOverlay,
  defaultTransform,
  type Clip,
} from '../types/splice';

function makeClip(overrides: Partial<Clip>): Clip {
  return {
    id: 'clip-1',
    assetId: 'asset-1',
    name: 'Clip 1',
    timelineStartMs: 0,
    sourceInMs: 0,
    sourceOutMs: 4000,
    speed: 1,
    audio: defaultAudioSettings(),
    text: null,
    transform: defaultTransform(),
    color: defaultColorAdjust(),
    ...overrides,
  };
}

describe('compositor helpers', () => {
  it('returns active video and text clips at timeMs while respecting track mute', () => {
    const project = createEmptyProject();
    project.tracks[0].clips.push(
      makeClip({ id: 'v1', timelineStartMs: 1000, sourceInMs: 500, sourceOutMs: 4500, speed: 2 })
    );
    project.tracks[2].clips.push(
      makeClip({
        id: 't1',
        assetId: null,
        timelineStartMs: 1200,
        sourceInMs: 0,
        sourceOutMs: 2000,
        text: defaultTextOverlay('Hello'),
      })
    );

    // At 1500ms: v1 is active (1000..3000ms due to 2x speed), t1 is active (1200..3200ms)
    const active = getActiveClipsAtTime(project, 1500);
    expect(active.map((a) => a.clip.id)).toEqual(['v1', 't1']);
    // Source time for v1: sourceInMs(500) + local(500) * speed(2) = 1500
    expect(active[0].sourceTimeMs).toBe(1500);

    // Muting text track hides t1
    project.tracks[2].muted = true;
    expect(getActiveClipsAtTime(project, 1500).map((a) => a.clip.id)).toEqual(['v1']);
  });

  it('computes audio gain with volume, mute, fade-in, and fade-out', () => {
    const clip = makeClip({
      timelineStartMs: 1000,
      sourceInMs: 0,
      sourceOutMs: 4000,
      audio: { volume: 1.5, muted: false, fadeInMs: 1000, fadeOutMs: 1000 },
    });

    // Mid-clip -> full volume 1.5
    expect(computeClipGainAtTime(clip, false, 3000)).toBeCloseTo(1.5, 4);
    // Halfway through fade-in (1500ms -> 500ms local) -> 0.75
    expect(computeClipGainAtTime(clip, false, 1500)).toBeCloseTo(0.75, 4);
    // Halfway through fade-out (4500ms -> 500ms remaining) -> 0.75
    expect(computeClipGainAtTime(clip, false, 4500)).toBeCloseTo(0.75, 4);
    // Muted track -> 0
    expect(computeClipGainAtTime(clip, true, 3000)).toBe(0);
    // Muted clip -> 0
    const mutedClip = makeClip({ audio: { volume: 1.5, muted: true, fadeInMs: 0, fadeOutMs: 0 } });
    expect(computeClipGainAtTime(mutedClip, false, 1000)).toBe(0);
  });

  it('includes dedicated audio track clips in audible playback list while respecting track mute', () => {
    const project = createEmptyProject();
    project.tracks[0].clips.push(
      makeClip({ id: 'v1', assetId: 'asset-v1', timelineStartMs: 0, sourceOutMs: 5000 })
    );
    project.tracks[1].clips.push(
      makeClip({ id: 'a1', assetId: 'asset-a1', timelineStartMs: 1000, sourceOutMs: 4000 })
    );

    const audible = getActiveAudibleClipsAtTime(project, 2000);
    expect(audible.map((a) => a.clip.id)).toEqual(['v1', 'a1']);

    project.tracks[1].muted = true;
    expect(getActiveAudibleClipsAtTime(project, 2000).map((a) => a.clip.id)).toEqual(['v1']);
  });
});
