import { beforeEach, describe, expect, it } from 'vitest';
import { importMedia, resetMockState, toRustCommand } from '../api/bridge';
import { useEditorStore } from '../store/useEditorStore';

describe('useEditorStore actions', () => {
  beforeEach(async () => {
    resetMockState();
    await useEditorStore.getState().init();
  });

  it('imports media, adds clip to timeline, splits, deletes, and supports undo/redo', async () => {
    const asset = await importMedia('C:\\videos\\demo.mp4');
    await useEditorStore.getState().init();
    expect(useEditorStore.getState().project.assets).toHaveLength(1);

    await useEditorStore.getState().addAssetToTimeline(asset, 0);
    const vTrack = useEditorStore.getState().project.tracks[0];
    expect(vTrack.clips).toHaveLength(1);
    const clipId = vTrack.clips[0].id;
    expect(useEditorStore.getState().selectedClipId).toBe(clipId);

    // Split at 4000ms
    useEditorStore.getState().setPlayheadMs(4000, false);
    await useEditorStore.getState().splitAtPlayhead();
    expect(useEditorStore.getState().project.tracks[0].clips).toHaveLength(2);
    expect(useEditorStore.getState().history.canUndo).toBe(true);

    // Undo split
    await useEditorStore.getState().undo();
    expect(useEditorStore.getState().project.tracks[0].clips).toHaveLength(1);
    expect(useEditorStore.getState().history.canRedo).toBe(true);

    // Redo split
    await useEditorStore.getState().redo();
    expect(useEditorStore.getState().project.tracks[0].clips).toHaveLength(2);

    // Delete first clip
    const firstId = useEditorStore.getState().project.tracks[0].clips[0].id;
    useEditorStore.getState().selectClip(firstId);
    await useEditorStore.getState().deleteSelectedClip();
    expect(useEditorStore.getState().project.tracks[0].clips).toHaveLength(1);
  });

  it('adds text clip, imports SRT, detaches audio, and runs silence detection + auto-cut', async () => {
    await useEditorStore.getState().addTextClip('Intro Title');
    const textTrack = useEditorStore.getState().project.tracks.find((t) => t.trackType === 'text')!;
    expect(textTrack.clips).toHaveLength(1);
    expect(textTrack.clips[0].text?.content).toBe('Intro Title');

    const srt = `1\n00:00:01,000 --> 00:00:02,500\nLine One\n\n2\n00:00:03,000 --> 00:00:05,000\nLine Two\n`;
    await useEditorStore.getState().importSrtContent(srt);
    const refreshedTextTrack = useEditorStore
      .getState()
      .project.tracks.find((t) => t.trackType === 'text')!;
    expect(refreshedTextTrack.clips).toHaveLength(3);

    // Add a video clip and detach its audio
    const asset = await importMedia('C:\\videos\\speech.mp4');
    await useEditorStore.getState().init();
    await useEditorStore.getState().addAssetToTimeline(asset, 0);
    const vClip = useEditorStore.getState().project.tracks[0].clips[0];

    await useEditorStore.getState().detachAudio(vClip.id);
    const afterDetach = useEditorStore.getState().project;
    expect(afterDetach.tracks[0].clips[0].audio.muted).toBe(true);
    expect(afterDetach.tracks[1].clips).toHaveLength(1);

    // Detect silence & auto-cut
    const segs = await useEditorStore.getState().detectSilenceForClip(vClip, -35, 200);
    expect(Array.isArray(segs)).toBe(true);
    if (segs.length > 0) {
      await useEditorStore.getState().autoCutSilencesForClip(vClip);
      expect(useEditorStore.getState().project.tracks[0].clips.length).toBeGreaterThanOrEqual(1);
    }
  });

  it('serializes TimelineCommand into exact splice_core::Command wire format', () => {
    expect(
      toRustCommand({ type: 'moveClip', clipId: 'c1', newStartMs: 2500, targetTrackId: 't2' })
    ).toEqual({
      type: 'moveClip',
      clip_id: 'c1',
      new_start_ms: 2500,
      target_track_id: 't2',
    });
    expect(toRustCommand({ type: 'setPlayhead', positionMs: 1200 })).toEqual({
      type: 'setPlayhead',
      position_ms: 1200,
    });
    expect(toRustCommand({ type: 'setTrackMuted', trackId: 't1', muted: true })).toEqual({
      type: 'setTrackMuted',
      track_id: 't1',
      muted: true,
    });
  });

  it('places video, audio, and text freely at arbitrary timestamps and auto-creates tracks on __new__', async () => {
    const videoAsset = await importMedia('C:\\videos\\clip_a.mp4');
    const audioAsset = await importMedia('C:\\audio\\bgm.mp3');
    await useEditorStore.getState().init();

    // Place video at 12500ms on a brand-new video track
    await useEditorStore.getState().addAssetToTimeline(videoAsset, 12500, '__new__');
    // Place audio at 5200ms on a brand-new audio track
    await useEditorStore.getState().addAssetToTimeline(audioAsset, 5200, '__new__');
    // Place text at 7800ms on a brand-new text track
    await useEditorStore.getState().addTextClip('Free Placed Title', {
      timelineStartMs: 7800,
      trackId: '__new__',
      durationMs: 2500,
    });

    const proj = useEditorStore.getState().project;
    const videoTracks = proj.tracks.filter((t) => t.trackType === 'video');
    const audioTracks = proj.tracks.filter((t) => t.trackType === 'audio');
    const textTracks = proj.tracks.filter((t) => t.trackType === 'text');

    expect(videoTracks).toHaveLength(2);
    expect(videoTracks[1].clips[0].timelineStartMs).toBe(12500);
    expect(audioTracks).toHaveLength(2);
    expect(audioTracks[1].clips[0].timelineStartMs).toBe(5200);
    expect(textTracks).toHaveLength(2);
    expect(textTracks[1].clips[0].timelineStartMs).toBe(7800);

    // Move existing video clip to another newly auto-created video track at 22000ms
    const movedId = videoTracks[1].clips[0].id;
    await useEditorStore.getState().moveClip(movedId, 22000, '__new__');
    const afterMove = useEditorStore.getState().project;
    const vTracksAfter = afterMove.tracks.filter((t) => t.trackType === 'video');
    expect(vTracksAfter).toHaveLength(3);
    expect(vTracksAfter[2].clips[0].id).toBe(movedId);
    expect(vTracksAfter[2].clips[0].timelineStartMs).toBe(22000);
  });
});
