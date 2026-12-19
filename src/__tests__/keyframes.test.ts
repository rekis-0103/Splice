import { beforeEach, describe, expect, it } from 'vitest';
import {
  applyEasing,
  evaluateClipColor,
  evaluateClipTransform,
  evaluateClipVolume,
  evaluateKeyframe,
  evaluateTransitionState,
} from '../utils/compositor';
import {
  createDefaultExportSettings,
  defaultAudioSettings,
  defaultColorAdjust,
  defaultTransform,
  getExportPresetDimensions,
  type Clip,
  type Keyframe,
} from '../types/splice';
import { importMedia, resetMockState, toRustCommand } from '../api/bridge';
import { useEditorStore } from '../store/useEditorStore';

function makeClip(overrides: Partial<Clip> = {}): Clip {
  return {
    id: 'clip-1',
    assetId: 'asset-1',
    name: 'Demo',
    timelineStartMs: 0,
    sourceInMs: 0,
    sourceOutMs: 4000,
    speed: 1,
    audio: defaultAudioSettings(),
    text: null,
    transform: defaultTransform(),
    color: defaultColorAdjust(),
    transitionIn: null,
    transitionOut: null,
    keyframes: [],
    ...overrides,
  };
}

describe('Milestone 3 keyframe easing & interpolation', () => {
  it('applies all 4 easing curves accurately', () => {
    expect(applyEasing(0.5, 'linear')).toBeCloseTo(0.5, 4);
    expect(applyEasing(0.5, 'easeIn')).toBeCloseTo(0.25, 4);
    expect(applyEasing(0.5, 'easeOut')).toBeCloseTo(0.75, 4);
    expect(applyEasing(0.5, 'easeInOut')).toBeCloseTo(0.5, 4);
    expect(applyEasing(0.25, 'easeInOut')).toBeCloseTo(0.125, 4);
    expect(applyEasing(0.75, 'easeInOut')).toBeCloseTo(0.875, 4);
  });

  it('interpolates keyframed properties and clamps outside keyframe bounds', () => {
    const kfs: Keyframe[] = [
      { timeMs: 1000, property: 'opacity', value: 0, easing: 'linear' },
      { timeMs: 3000, property: 'opacity', value: 1, easing: 'linear' },
    ];
    expect(evaluateKeyframe(kfs, 'opacity', 0, 0.8)).toBe(0);
    expect(evaluateKeyframe(kfs, 'opacity', 2000, 0.8)).toBeCloseTo(0.5, 4);
    expect(evaluateKeyframe(kfs, 'opacity', 4000, 0.8)).toBe(1);
    expect(evaluateKeyframe(kfs, 'rotation', 2000, 15)).toBe(15);
  });

  it('evaluates clip transform, color, and volume from keyframes', () => {
    const clip = makeClip({
      keyframes: [
        { timeMs: 0, property: 'x', value: 0, easing: 'linear' },
        { timeMs: 1000, property: 'x', value: 200, easing: 'linear' },
        { timeMs: 0, property: 'brightness', value: 1, easing: 'linear' },
        { timeMs: 1000, property: 'brightness', value: 1.5, easing: 'linear' },
        { timeMs: 0, property: 'volume', value: 0.5, easing: 'linear' },
        { timeMs: 1000, property: 'volume', value: 1.5, easing: 'linear' },
      ],
    });

    expect(evaluateClipTransform(clip, 500).x).toBeCloseTo(100, 4);
    expect(evaluateClipColor(clip, 500).brightness).toBeCloseTo(1.25, 4);
    expect(evaluateClipVolume(clip, 500)).toBeCloseTo(1.0, 4);
  });
});

describe('Milestone 3 transitions', () => {
  it('evaluates crossfade, wipe, and slide states for in and out transitions', () => {
    const fadeClip = makeClip({
      transitionIn: { id: 't1', transitionType: 'crossfade', durationMs: 1000 },
      transitionOut: { id: 't2', transitionType: 'dissolve', durationMs: 1000 },
    });
    expect(evaluateTransitionState(fadeClip, 500, 1920, 1080).alphaMultiplier).toBeCloseTo(0.5, 4);
    expect(evaluateTransitionState(fadeClip, 2000, 1920, 1080).alphaMultiplier).toBeCloseTo(1, 4);
    expect(evaluateTransitionState(fadeClip, 3500, 1920, 1080).alphaMultiplier).toBeCloseTo(0.5, 4);

    const wipeClip = makeClip({
      transitionIn: { id: 't3', transitionType: 'wipeLeft', durationMs: 1000 },
    });
    const wipeState = evaluateTransitionState(wipeClip, 500, 1000, 500);
    expect(wipeState.clipRect).toEqual({ x: 0, y: 0, w: 500, h: 500 });

    const slideClip = makeClip({
      transitionIn: { id: 't4', transitionType: 'slideLeft', durationMs: 1000 },
    });
    expect(evaluateTransitionState(slideClip, 250, 1000, 500).offsetXFraction).toBeCloseTo(0.75, 4);
  });
});

describe('Milestone 3 & 4 commands, store actions, and export presets', () => {
  beforeEach(async () => {
    resetMockState();
    await useEditorStore.getState().init();
  });

  it('computes export presets and default export settings', () => {
    expect(getExportPresetDimensions('youtube1080p')).toEqual({ width: 1920, height: 1080 });
    expect(getExportPresetDimensions('fourK')).toEqual({ width: 3840, height: 2160 });
    expect(getExportPresetDimensions('vertical9x16')).toEqual({ width: 1080, height: 1920 });

    const defaults = createDefaultExportSettings('My Demo Cut');
    expect(defaults.outputPath).toBe('my_demo_cut.mp4');
    expect(defaults.codec).toBe('h264');
    expect(defaults.fps).toBe(30);
  });

  it('serializes Milestone 3 commands to exact splice_core::Command wire format', () => {
    expect(
      toRustCommand({
        type: 'addTransition',
        clipId: 'c1',
        position: 'in',
        transitionType: 'crossfade',
        durationMs: 600,
      })
    ).toEqual({
      type: 'addTransition',
      clip_id: 'c1',
      position: 'in',
      transition_type: 'crossfade',
      duration_ms: 600,
    });

    expect(
      toRustCommand({
        type: 'setKeyframe',
        clipId: 'c1',
        keyframe: { timeMs: 500, property: 'opacity', value: 0.5, easing: 'easeOut' },
      })
    ).toEqual({
      type: 'setKeyframe',
      clip_id: 'c1',
      keyframe: { timeMs: 500, property: 'opacity', value: 0.5, easing: 'easeOut' },
    });

    expect(
      toRustCommand({
        type: 'deleteKeyframe',
        clipId: 'c1',
        property: 'opacity',
        timeMs: 500,
      })
    ).toEqual({
      type: 'deleteKeyframe',
      clip_id: 'c1',
      property: 'opacity',
      time_ms: 500,
    });
  });

  it('updates transitions, keyframes, and runs mock export via store', async () => {
    const asset = await importMedia('C:\\videos\\clip.mp4');
    await useEditorStore.getState().init();
    await useEditorStore.getState().addAssetToTimeline(asset, 0);
    const clipId = useEditorStore.getState().project.tracks[0].clips[0].id;

    await useEditorStore.getState().addTransition(clipId, 'in', 'wipeLeft', 500);
    expect(useEditorStore.getState().project.tracks[0].clips[0].transitionIn?.transitionType).toBe(
      'wipeLeft'
    );

    await useEditorStore.getState().setKeyframe(clipId, {
      timeMs: 1000,
      property: 'scaleX',
      value: 1.4,
      easing: 'easeInOut',
    });
    expect(useEditorStore.getState().project.tracks[0].clips[0].keyframes).toHaveLength(1);

    await useEditorStore.getState().deleteKeyframe(clipId, 'scaleX', 1000);
    expect(useEditorStore.getState().project.tracks[0].clips[0].keyframes).toHaveLength(0);

    await useEditorStore.getState().removeTransition(clipId, 'in');
    expect(useEditorStore.getState().project.tracks[0].clips[0].transitionIn).toBeNull();

    await useEditorStore.getState().startExport(createDefaultExportSettings('test'));
    expect(useEditorStore.getState().exportProgress?.status).toBe('done');
  });
});
