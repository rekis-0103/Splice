import React, { useMemo, useRef, useState } from 'react';
import {
  Lock,
  Magnet,
  Scissors,
  Trash2,
  Unlock,
  VolumeX,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useEditorStore } from '../store/useEditorStore';
import type { Clip, SilenceSegment, Track } from '../types/splice';
import {
  collectSnapPoints,
  formatDuration,
  getClipDurationMs,
  getProjectDurationMs,
  snapTimeMs,
} from '../utils/timecode';

const TRACK_HEADER_W = 160;
const RULER_H = 24;
const TRACK_H = 54;

interface WaveformProps {
  peaks: number[];
  color: string;
}

const ClipWaveform: React.FC<WaveformProps> = ({ peaks, color }) => {
  if (!peaks || peaks.length === 0) return null;
  const maxBars = 80;
  const step = Math.max(1, Math.floor(peaks.length / maxBars));
  const sampled: number[] = [];
  for (let i = 0; i < peaks.length; i += step) {
    sampled.push(peaks[i]);
  }
  const w = sampled.length * 4;
  return (
    <svg
      viewBox={`0 0 ${w} 28`}
      preserveAspectRatio="none"
      className="absolute inset-x-0 bottom-0.5 h-6 w-full pointer-events-none opacity-80"
    >
      {sampled.map((peak, idx) => {
        const h = Math.max(2, Math.round(peak * 24));
        return (
          <rect
            key={idx}
            x={idx * 4 + 0.5}
            y={28 - h}
            width={2.4}
            height={h}
            rx={0.5}
            fill={color}
          />
        );
      })}
    </svg>
  );
};

interface DragState {
  mode: 'move' | 'trim-left' | 'trim-right';
  clip: Clip;
  track: Track;
  startX: number;
  origTimelineStartMs: number;
  origSourceInMs: number;
  origSourceOutMs: number;
  currentDeltaMs: number;
  snappedAtMs: number | null;
}

export const Timeline: React.FC = () => {
  const project = useEditorStore((s) => s.project);
  const selectedClipId = useEditorStore((s) => s.selectedClipId);
  const zoomPxPerSec = useEditorStore((s) => s.zoomPxPerSec);
  const snapEnabled = useEditorStore((s) => s.snapEnabled);
  const detectedSilences = useEditorStore((s) => s.detectedSilences);

  const selectClip = useEditorStore((s) => s.selectClip);
  const setPlayheadMs = useEditorStore((s) => s.setPlayheadMs);
  const splitAtPlayhead = useEditorStore((s) => s.splitAtPlayhead);
  const deleteSelectedClip = useEditorStore((s) => s.deleteSelectedClip);
  const toggleSnap = useEditorStore((s) => s.toggleSnap);
  const setZoomPxPerSec = useEditorStore((s) => s.setZoomPxPerSec);
  const addTrack = useEditorStore((s) => s.addTrack);
  const toggleTrackMute = useEditorStore((s) => s.toggleTrackMute);
  const toggleTrackLock = useEditorStore((s) => s.toggleTrackLock);
  const moveClip = useEditorStore((s) => s.moveClip);
  const trimClip = useEditorStore((s) => s.trimClip);

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<DragState | null>(null);

  const totalDurationMs = Math.max(30000, getProjectDurationMs(project) + 15000);
  const timelineWidthPx = Math.max(900, Math.ceil((totalDurationMs / 1000) * zoomPxPerSec));

  const msToPx = (ms: number) => (ms / 1000) * zoomPxPerSec;
  const pxToMs = (px: number) => Math.max(0, Math.round((px / zoomPxPerSec) * 1000));

  const assetMap = useMemo(() => {
    const m = new Map<string, (typeof project.assets)[number]>();
    for (const a of project.assets) m.set(a.id, a);
    return m;
  }, [project.assets]);

  // Ruler scrub handling (accounts for sticky left TRACK_HEADER_W)
  const updatePlayheadFromClientX = (clientX: number, syncBackend: boolean) => {
    const container = scrollContainerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const x = clientX - rect.left + container.scrollLeft - TRACK_HEADER_W;
    setPlayheadMs(pxToMs(x), syncBackend);
  };

  const handleRulerMouseDown = (e: React.MouseEvent) => {
    updatePlayheadFromClientX(e.clientX, false);
    const onMove = (ev: MouseEvent) => updatePlayheadFromClientX(ev.clientX, false);
    const onUp = (ev: MouseEvent) => {
      updatePlayheadFromClientX(ev.clientX, true);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // Clip drag & trim handlers
  const startClipDrag = (
    e: React.MouseEvent,
    mode: DragState['mode'],
    track: Track,
    clip: Clip
  ) => {
    e.stopPropagation();
    selectClip(clip.id, track.id);
    if (track.locked) return;

    const snapPoints = collectSnapPoints(project, clip.id);
    const thresholdMs = Math.round((10 / zoomPxPerSec) * 1000);

    const initial: DragState = {
      mode,
      clip,
      track,
      startX: e.clientX,
      origTimelineStartMs: clip.timelineStartMs,
      origSourceInMs: clip.sourceInMs,
      origSourceOutMs: clip.sourceOutMs,
      currentDeltaMs: 0,
      snappedAtMs: null,
    };
    setDrag(initial);

    let latestState = initial;

    const onMove = (ev: MouseEvent) => {
      const dxPx = ev.clientX - initial.startX;
      let deltaMs = Math.round((dxPx / zoomPxPerSec) * 1000);
      let snappedAtMs: number | null = null;

      if (mode === 'move' && snapEnabled) {
        const candidateStart = Math.max(0, initial.origTimelineStartMs + deltaMs);
        const snap = snapTimeMs(candidateStart, snapPoints, thresholdMs);
        if (snap.snappedTo !== null) {
          deltaMs = snap.snappedMs - initial.origTimelineStartMs;
          snappedAtMs = snap.snappedTo;
        }
      }

      latestState = { ...initial, currentDeltaMs: deltaMs, snappedAtMs };
      setDrag(latestState);
    };

    const onUp = async () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      const finalDrag = latestState;
      setDrag(null);

      if (Math.abs(finalDrag.currentDeltaMs) < 10) return;

      const speed = clip.speed > 0 ? clip.speed : 1;
      if (mode === 'move') {
        const newStart = Math.max(0, finalDrag.origTimelineStartMs + finalDrag.currentDeltaMs);
        await moveClip(clip.id, newStart, track.id);
      } else if (mode === 'trim-left') {
        const maxShift = getClipDurationMs(clip) - 100;
        const clampedDelta = Math.max(
          -finalDrag.origTimelineStartMs,
          Math.min(maxShift, finalDrag.currentDeltaMs)
        );
        const newTimelineStartMs = Math.max(0, finalDrag.origTimelineStartMs + clampedDelta);
        const newSourceInMs = Math.max(
          0,
          Math.min(
            finalDrag.origSourceOutMs - 100,
            Math.round(finalDrag.origSourceInMs + clampedDelta * speed)
          )
        );
        await trimClip(clip.id, { newTimelineStartMs, newSourceInMs });
      } else if (mode === 'trim-right') {
        const newSourceOutMs = Math.max(
          finalDrag.origSourceInMs + 100,
          Math.round(finalDrag.origSourceOutMs + finalDrag.currentDeltaMs * speed)
        );
        await trimClip(clip.id, { newSourceOutMs });
      }
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // Compute ruler major ticks + 4 minor sub-ticks per interval
  const tickStepSec = zoomPxPerSec >= 120 ? 1 : zoomPxPerSec >= 60 ? 2 : 5;
  const totalSecs = Math.ceil(totalDurationMs / 1000);
  const ticks: number[] = [];
  for (let s = 0; s <= totalSecs; s += tickStepSec) {
    ticks.push(s);
  }

  const getTrackMeta = (track: Track) => {
    if (track.trackType === 'video') {
      return {
        accentBar: '#3B6794',
        clipBg: 'bg-[#1E3348] border-[#2E4F6E]',
        headerBar: 'bg-[#27435E]',
        waveColor: '#6CA6DE',
      };
    }
    if (track.trackType === 'audio') {
      return {
        accentBar: '#326855',
        clipBg: 'bg-[#1A332B] border-[#285245]',
        headerBar: 'bg-[#214237]',
        waveColor: '#4EB38B',
      };
    }
    return {
      accentBar: '#685085',
      clipBg: 'bg-[#30253D] border-[#4B3A61]',
      headerBar: 'bg-[#3D2F4F]',
      waveColor: '#9F7AEA',
    };
  };

  const renderClipGeometry = (clip: Clip) => {
    let startMs = clip.timelineStartMs;
    let durationMs = getClipDurationMs(clip);

    if (drag && drag.clip.id === clip.id) {
      if (drag.mode === 'move') {
        startMs = Math.max(0, drag.origTimelineStartMs + drag.currentDeltaMs);
      } else if (drag.mode === 'trim-left') {
        const clamped = Math.max(
          -drag.origTimelineStartMs,
          Math.min(durationMs - 100, drag.currentDeltaMs)
        );
        startMs = Math.max(0, drag.origTimelineStartMs + clamped);
        durationMs = Math.max(100, durationMs - clamped);
      } else if (drag.mode === 'trim-right') {
        durationMs = Math.max(100, durationMs + drag.currentDeltaMs);
      }
    }

    return {
      leftPx: msToPx(startMs),
      widthPx: Math.max(22, msToPx(durationMs)),
      durationMs,
    };
  };

  return (
    <section
      aria-label="Timeline"
      className="h-72 shrink-0 bg-[#151517] border-t border-[#27272C] flex flex-col min-h-0"
    >
      {/* Compact NLE Timeline Toolbar */}
      <div className="h-8 shrink-0 px-2.5 border-b border-[#27272C] bg-[#151517] flex items-center justify-between gap-2">
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={splitAtPlayhead}
            title="Split at Playhead (S)"
            aria-label="Split clip at playhead"
            className="h-6 px-2 rounded-[3px] hover:bg-[#232327] text-[11px] text-[#EAEAEF] flex items-center gap-1.5 transition-colors"
          >
            <Scissors className="w-3 h-3 text-[#9E9EA8]" />
            <span>Split</span>
            <kbd className="text-[10px] font-mono text-[#767680]">S</kbd>
          </button>

          <button
            type="button"
            onClick={deleteSelectedClip}
            disabled={!selectedClipId}
            title="Delete Selected Clip (Del)"
            aria-label="Delete selected clip"
            className="h-6 px-2 rounded-[3px] hover:bg-[#232327] disabled:opacity-30 text-[11px] text-[#EAEAEF] flex items-center gap-1.5 transition-colors"
          >
            <Trash2 className="w-3 h-3 text-[#9E9EA8]" />
            <span>Delete</span>
          </button>

          <button
            type="button"
            onClick={toggleSnap}
            title="Toggle Magnetic Snap"
            aria-label="Toggle magnetic snap"
            aria-pressed={snapEnabled}
            className={`h-6 px-2 rounded-[3px] border text-[11px] flex items-center gap-1.5 transition-colors ${
              snapEnabled
                ? 'bg-[#4F8FF7]/20 border-[#4F8FF7]/40 text-[#8AB4F8]'
                : 'border-transparent hover:bg-[#232327] text-[#9E9EA8] hover:text-[#EAEAEF]'
            }`}
          >
            <Magnet className="w-3 h-3" />
            <span>Snap</span>
          </button>

          <div className="h-4 w-px bg-[#27272C] mx-1.5" />

          <button
            type="button"
            onClick={() => addTrack('video')}
            aria-label="Add video track"
            className="h-6 px-2 rounded-[3px] hover:bg-[#232327] text-[11px] text-[#9E9EA8] hover:text-[#EAEAEF] flex items-center gap-1.5 transition-colors"
          >
            <span className="w-1.5 h-1.5 rounded-full bg-[#4F8FF7]" />
            <span>+ Video</span>
          </button>
          <button
            type="button"
            onClick={() => addTrack('audio')}
            aria-label="Add audio track"
            className="h-6 px-2 rounded-[3px] hover:bg-[#232327] text-[11px] text-[#9E9EA8] hover:text-[#EAEAEF] flex items-center gap-1.5 transition-colors"
          >
            <span className="w-1.5 h-1.5 rounded-full bg-[#38A169]" />
            <span>+ Audio</span>
          </button>
          <button
            type="button"
            onClick={() => addTrack('text')}
            aria-label="Add text track"
            className="h-6 px-2 rounded-[3px] hover:bg-[#232327] text-[11px] text-[#9E9EA8] hover:text-[#EAEAEF] flex items-center gap-1.5 transition-colors"
          >
            <span className="w-1.5 h-1.5 rounded-full bg-[#9F7AEA]" />
            <span>+ Text</span>
          </button>
        </div>

        {/* Compact Zoom Controls */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setZoomPxPerSec(zoomPxPerSec - 20)}
            aria-label="Zoom out timeline"
            title="Zoom Out"
            className="h-6 w-6 rounded-[3px] hover:bg-[#232327] text-[#9E9EA8] hover:text-[#EAEAEF] flex items-center justify-center"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <input
            type="range"
            aria-label="Timeline zoom"
            min={20}
            max={240}
            value={zoomPxPerSec}
            onChange={(e) => setZoomPxPerSec(Number(e.target.value))}
            className="w-24"
          />
          <button
            type="button"
            onClick={() => setZoomPxPerSec(zoomPxPerSec + 20)}
            aria-label="Zoom in timeline"
            title="Zoom In"
            className="h-6 w-6 rounded-[3px] hover:bg-[#232327] text-[#9E9EA8] hover:text-[#EAEAEF] flex items-center justify-center"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <span className="font-mono text-[10px] text-[#8A8A94] tabular-nums w-12 text-right">
            {zoomPxPerSec}px/s
          </span>
        </div>
      </div>

      {/* Unified Scroll Container (Synced Vertical Scroll with Sticky Left Headers & Sticky Top Ruler) */}
      <div
        ref={scrollContainerRef}
        className="flex-1 overflow-auto relative bg-[#0E0E10]"
        onClick={() => selectClip(null)}
      >
        <div
          className="relative"
          style={{ width: TRACK_HEADER_W + timelineWidthPx, minHeight: '100%' }}
        >
          {/* Sticky Top Row: Corner Cell + Time Ruler */}
          <div className="sticky top-0 z-30 flex" style={{ height: RULER_H }}>
            <div
              style={{ width: TRACK_HEADER_W }}
              className="sticky left-0 z-40 shrink-0 bg-[#151517] border-r border-b border-[#27272C] px-2.5 flex items-center text-[10px] font-mono uppercase tracking-[0.05em] text-[#8A8A94]"
            >
              Tracks ({project.tracks.length})
            </div>

            <div
              onMouseDown={handleRulerMouseDown}
              style={{ width: timelineWidthPx }}
              className="relative shrink-0 bg-[#151517] border-b border-[#27272C] cursor-ew-resize select-none"
            >
              {ticks.map((sec) => {
                const leftPx = msToPx(sec * 1000);
                const subStepPx = msToPx((tickStepSec * 1000) / 5);
                return (
                  <React.Fragment key={sec}>
                    {/* Major Tick */}
                    <div
                      className="absolute bottom-0 h-3 border-l border-[#3E3E46] pointer-events-none"
                      style={{ left: leftPx }}
                    >
                      <span className="absolute -top-2.5 left-1 font-mono text-[10px] text-[#8A8A94] tabular-nums whitespace-nowrap">
                        {formatDuration(sec * 1000)}
                      </span>
                    </div>
                    {/* 4 Minor Sub-Ticks */}
                    {[1, 2, 3, 4].map((sub) => (
                      <div
                        key={sub}
                        className="absolute bottom-0 h-1.5 border-l border-[#27272C] pointer-events-none"
                        style={{ left: leftPx + sub * subStepPx }}
                      />
                    ))}
                  </React.Fragment>
                );
              })}
            </div>
          </div>

          {/* Track Rows: Sticky Left Header + Track Lane */}
          {project.tracks.map((track) => {
            const meta = getTrackMeta(track);
            return (
              <div key={track.id} className="flex" style={{ height: TRACK_H }}>
                {/* Sticky Track Header */}
                <div
                  style={{
                    width: TRACK_HEADER_W,
                    borderLeftColor: meta.accentBar,
                  }}
                  onClick={(e) => e.stopPropagation()}
                  className="sticky left-0 z-20 shrink-0 bg-[#1B1B1E] border-l-2 border-r border-b border-[#27272C] px-2 flex items-center justify-between gap-1"
                >
                  <span className="text-[11px] font-medium text-[#EAEAEF] truncate">
                    {track.name}
                  </span>
                  <div className="flex items-center gap-0.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => toggleTrackMute(track.id)}
                      title={track.muted ? 'Unmute Track' : 'Mute Track'}
                      aria-label={track.muted ? `Unmute ${track.name}` : `Mute ${track.name}`}
                      aria-pressed={track.muted}
                      className={`h-5 w-5 rounded-[2px] font-mono text-[10px] font-semibold flex items-center justify-center transition-colors ${
                        track.muted
                          ? 'bg-[#E5484D] text-white'
                          : 'bg-[#232327] text-[#9E9EA8] hover:text-[#EAEAEF]'
                      }`}
                    >
                      M
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleTrackLock(track.id)}
                      title={track.locked ? 'Unlock Track' : 'Lock Track'}
                      aria-label={track.locked ? `Unlock ${track.name}` : `Lock ${track.name}`}
                      aria-pressed={track.locked}
                      className={`h-5 w-5 rounded-[2px] flex items-center justify-center transition-colors ${
                        track.locked
                          ? 'bg-[#D99B26] text-[#0E0E10]'
                          : 'bg-[#232327] text-[#9E9EA8] hover:text-[#EAEAEF]'
                      }`}
                    >
                      {track.locked ? (
                        <Lock className="w-3 h-3" />
                      ) : (
                        <Unlock className="w-3 h-3" />
                      )}
                    </button>
                  </div>
                </div>

                {/* Track Lane */}
                <div
                  style={{ width: timelineWidthPx }}
                  className={`relative shrink-0 border-b border-[#27272C]/80 ${
                    track.muted ? 'opacity-45' : ''
                  }`}
                >
                  {track.clips.map((clip) => {
                    const { leftPx, widthPx } = renderClipGeometry(clip);
                    const isSelected = selectedClipId === clip.id;
                    const asset = clip.assetId ? assetMap.get(clip.assetId) : undefined;
                    const silences: SilenceSegment[] = clip.assetId
                      ? detectedSilences[clip.assetId] ?? []
                      : [];

                    return (
                      <div
                        key={clip.id}
                        onMouseDown={(e) => startClipDrag(e, 'move', track, clip)}
                        onClick={(e) => {
                          e.stopPropagation();
                          selectClip(clip.id, track.id);
                        }}
                        style={{ left: leftPx, width: widthPx }}
                        className={`absolute top-1 bottom-1 rounded-[3px] border overflow-hidden select-none ${
                          track.locked ? 'cursor-not-allowed' : 'cursor-grab active:cursor-grabbing'
                        } ${meta.clipBg} ${
                          isSelected ? 'border-[#EAEAEF] ring-1 ring-[#EAEAEF]/80 z-10' : ''
                        }`}
                      >
                        {/* Top Clip Header Strip */}
                        <div
                          className={`relative z-10 h-4 px-1.5 flex items-center justify-between gap-1 pointer-events-none ${meta.headerBar}`}
                        >
                          <span className="text-[10px] font-medium text-[#EAEAEF] truncate leading-none">
                            {clip.text?.content || clip.name}
                          </span>
                          {clip.audio.muted && track.trackType !== 'text' && (
                            <VolumeX className="w-2.5 h-2.5 text-[#E5484D] shrink-0" />
                          )}
                        </div>

                        {/* Audio Waveform */}
                        {asset && asset.waveformPeaks.length > 0 && track.trackType !== 'text' && (
                          <ClipWaveform peaks={asset.waveformPeaks} color={meta.waveColor} />
                        )}

                        {/* Transition In / Out Diagonal Indicators */}
                        {clip.transitionIn && clip.transitionIn.durationMs > 0 && (
                          <svg
                            viewBox="0 0 100 100"
                            preserveAspectRatio="none"
                            style={{
                              width: Math.min(widthPx * 0.45, Math.max(12, msToPx(clip.transitionIn.durationMs))),
                            }}
                            className="absolute left-0 top-4 bottom-0 h-[calc(100%-16px)] pointer-events-none z-10"
                            aria-hidden="true"
                          >
                            <polygon points="0,100 100,0 0,0" fill="rgba(234, 234, 239, 0.16)" />
                            <line x1="0" y1="100" x2="100" y2="0" stroke="rgba(234, 234, 239, 0.45)" strokeWidth="2" />
                          </svg>
                        )}
                        {clip.transitionOut && clip.transitionOut.durationMs > 0 && (
                          <svg
                            viewBox="0 0 100 100"
                            preserveAspectRatio="none"
                            style={{
                              width: Math.min(widthPx * 0.45, Math.max(12, msToPx(clip.transitionOut.durationMs))),
                            }}
                            className="absolute right-0 top-4 bottom-0 h-[calc(100%-16px)] pointer-events-none z-10"
                            aria-hidden="true"
                          >
                            <polygon points="0,0 100,0 100,100" fill="rgba(234, 234, 239, 0.16)" />
                            <line x1="0" y1="0" x2="100" y2="100" stroke="rgba(234, 234, 239, 0.45)" strokeWidth="2" />
                          </svg>
                        )}

                        {/* Keyframe Diamond Markers */}
                        {clip.keyframes && clip.keyframes.length > 0 && (
                          <div className="absolute inset-x-0 bottom-0.5 h-2.5 pointer-events-none z-15">
                            {clip.keyframes.map((kf, kIdx) => (
                              <div
                                key={`${kf.property}-${kf.timeMs}-${kIdx}`}
                                style={{ left: Math.max(4, Math.min(widthPx - 6, msToPx(kf.timeMs))) }}
                                className="absolute bottom-0.5 -ml-1 w-1.5 h-1.5 rotate-45 bg-[#4F8FF7] border border-[#0E0E10]"
                                title={`${kf.property} @ ${formatDuration(kf.timeMs)}`}
                              />
                            ))}
                          </div>
                        )}

                        {/* Detected Silence Highlights */}
                        {silences.map((seg, idx) => {
                          if (seg.endMs <= clip.sourceInMs || seg.startMs >= clip.sourceOutMs) {
                            return null;
                          }
                          const speed = clip.speed > 0 ? clip.speed : 1;
                          const relStart = Math.max(0, (seg.startMs - clip.sourceInMs) / speed);
                          const relEnd = Math.min(
                            getClipDurationMs(clip),
                            (seg.endMs - clip.sourceInMs) / speed
                          );
                          return (
                            <div
                              key={idx}
                              style={{
                                left: msToPx(relStart),
                                width: Math.max(3, msToPx(relEnd - relStart)),
                              }}
                              className="absolute inset-y-0 bg-[#D99B26]/25 border-x border-[#D99B26]/60 pointer-events-none"
                              title="Detected silence"
                            />
                          );
                        })}

                        {/* Left & Right Trim Handles with Grip Bars */}
                        {!track.locked && (
                          <>
                            <div
                              onMouseDown={(e) => startClipDrag(e, 'trim-left', track, clip)}
                              className="group/trim absolute left-0 inset-y-0 w-1.5 cursor-ew-resize z-20 flex items-center justify-center hover:bg-[#EAEAEF]/20"
                              title="Trim Start"
                            >
                              <span className="w-[1.5px] h-4 rounded-full bg-[#EAEAEF] opacity-0 group-hover/trim:opacity-90" />
                            </div>
                            <div
                              onMouseDown={(e) => startClipDrag(e, 'trim-right', track, clip)}
                              className="group/trim absolute right-0 inset-y-0 w-1.5 cursor-ew-resize z-20 flex items-center justify-center hover:bg-[#EAEAEF]/20"
                              title="Trim End"
                            >
                              <span className="w-[1.5px] h-4 rounded-full bg-[#EAEAEF] opacity-0 group-hover/trim:opacity-90" />
                            </div>
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}

          {/* Snap Indicator Line */}
          {drag?.snappedAtMs !== null && drag?.snappedAtMs !== undefined && (
            <div
              style={{ left: TRACK_HEADER_W + msToPx(drag.snappedAtMs) }}
              className="absolute top-0 bottom-0 w-px bg-[#D99B26] z-30 pointer-events-none"
            />
          )}

          {/* Pro Red Playhead Needle + Pentagon Scrub Cap */}
          <div
            style={{ left: TRACK_HEADER_W + msToPx(project.playheadMs) }}
            className="absolute top-0 bottom-0 w-[1.5px] bg-[#E5484D] z-35 pointer-events-none"
          >
            <svg
              width="11"
              height="12"
              viewBox="0 0 11 12"
              className="absolute top-0 -left-[4.75px] block"
              aria-hidden="true"
            >
              <polygon points="0,0 11,0 11,7 5.5,12 0,7" fill="#E5484D" />
            </svg>
          </div>
        </div>
      </div>
    </section>
  );
};
