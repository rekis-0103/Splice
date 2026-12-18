import React, { useMemo, useRef, useState } from 'react';
import {
  Film,
  Lock,
  Magnet,
  Music,
  Plus,
  Scissors,
  Trash2,
  Type,
  Unlock,
  Volume2,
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

const TRACK_HEADER_W = 168;
const RULER_H = 28;
const TRACK_H = 58;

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
      viewBox={`0 0 ${w} 32`}
      preserveAspectRatio="none"
      className="absolute inset-x-0 bottom-0.5 h-6 w-full pointer-events-none opacity-65"
    >
      {sampled.map((peak, idx) => {
        const h = Math.max(2, Math.round(peak * 28));
        return (
          <rect
            key={idx}
            x={idx * 4 + 0.5}
            y={32 - h}
            width={2.5}
            height={h}
            rx={0.75}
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

  // Ruler scrub handling
  const updatePlayheadFromClientX = (clientX: number, syncBackend: boolean) => {
    const container = scrollContainerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const x = clientX - rect.left + container.scrollLeft;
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

  // Compute ruler tick interval based on zoom
  const tickStepSec = zoomPxPerSec >= 120 ? 1 : zoomPxPerSec >= 60 ? 2 : 5;
  const totalSecs = Math.ceil(totalDurationMs / 1000);
  const ticks: number[] = [];
  for (let s = 0; s <= totalSecs; s += tickStepSec) {
    ticks.push(s);
  }

  const getTrackMeta = (track: Track) => {
    if (track.trackType === 'video') {
      return {
        icon: <Film className="w-3.5 h-3.5 text-[#38bdf8]" />,
        clipBg: 'bg-[#0ea5e9]/20 border-[#38bdf8]/50',
        clipSelected: 'bg-[#0ea5e9]/35 border-[#38bdf8] ring-1 ring-[#38bdf8]/60',
        waveColor: '#38bdf8',
      };
    }
    if (track.trackType === 'audio') {
      return {
        icon: <Music className="w-3.5 h-3.5 text-emerald-400" />,
        clipBg: 'bg-emerald-500/20 border-emerald-500/50',
        clipSelected: 'bg-emerald-500/35 border-emerald-400 ring-1 ring-emerald-400/60',
        waveColor: '#34d399',
      };
    }
    return {
      icon: <Type className="w-3.5 h-3.5 text-[#818cf8]" />,
      clipBg: 'bg-[#6366f1]/25 border-[#6366f1]/55',
      clipSelected: 'bg-[#6366f1]/40 border-[#818cf8] ring-1 ring-[#818cf8]/60',
      waveColor: '#818cf8',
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
    <section className="h-72 shrink-0 bg-[#12151b] border-t border-[#242a35] flex flex-col min-h-0">
      {/* Timeline Toolbar */}
      <div className="h-10 shrink-0 px-3 border-b border-[#242a35] bg-[#0e1116] flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={splitAtPlayhead}
            title="Split at Playhead (S)"
            className="h-7 px-2.5 rounded bg-[#181c24] hover:bg-[#1f2530] border border-[#242a35] text-xs text-slate-200 flex items-center gap-1.5 cursor-pointer"
          >
            <Scissors className="w-3.5 h-3.5 text-[#38bdf8]" />
            <span>Split</span>
            <kbd className="text-[10px] font-mono text-slate-500">S</kbd>
          </button>

          <button
            type="button"
            onClick={deleteSelectedClip}
            disabled={!selectedClipId}
            title="Delete Selected Clip (Del)"
            className="h-7 px-2.5 rounded bg-[#181c24] hover:bg-rose-500/20 disabled:opacity-35 border border-[#242a35] hover:border-rose-500/40 text-xs text-slate-200 flex items-center gap-1.5 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5 text-rose-400" />
            <span>Delete</span>
          </button>

          <button
            type="button"
            onClick={toggleSnap}
            title="Toggle Magnetic Snap"
            className={`h-7 px-2.5 rounded border text-xs flex items-center gap-1.5 cursor-pointer ${
              snapEnabled
                ? 'bg-[#38bdf8]/15 border-[#38bdf8]/50 text-[#38bdf8]'
                : 'bg-[#181c24] border-[#242a35] text-slate-400 hover:text-white'
            }`}
          >
            <Magnet className="w-3.5 h-3.5" />
            <span>Snap</span>
          </button>

          <div className="h-4 w-px bg-[#242a35] mx-1" />

          <button
            type="button"
            onClick={() => addTrack('video')}
            className="h-7 px-2 rounded bg-[#181c24] hover:bg-[#1f2530] border border-[#242a35] text-[11px] text-slate-300 hover:text-white flex items-center gap-1 cursor-pointer"
          >
            <Plus className="w-3 h-3 text-[#38bdf8]" />
            <span>Video</span>
          </button>
          <button
            type="button"
            onClick={() => addTrack('audio')}
            className="h-7 px-2 rounded bg-[#181c24] hover:bg-[#1f2530] border border-[#242a35] text-[11px] text-slate-300 hover:text-white flex items-center gap-1 cursor-pointer"
          >
            <Plus className="w-3 h-3 text-emerald-400" />
            <span>Audio</span>
          </button>
          <button
            type="button"
            onClick={() => addTrack('text')}
            className="h-7 px-2 rounded bg-[#181c24] hover:bg-[#1f2530] border border-[#242a35] text-[11px] text-slate-300 hover:text-white flex items-center gap-1 cursor-pointer"
          >
            <Plus className="w-3 h-3 text-[#818cf8]" />
            <span>Text</span>
          </button>
        </div>

        {/* Zoom Controls */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setZoomPxPerSec(zoomPxPerSec - 20)}
            className="p-1 text-slate-400 hover:text-white cursor-pointer"
            title="Zoom Out"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <input
            type="range"
            min={20}
            max={240}
            value={zoomPxPerSec}
            onChange={(e) => setZoomPxPerSec(Number(e.target.value))}
            className="w-24"
          />
          <button
            type="button"
            onClick={() => setZoomPxPerSec(zoomPxPerSec + 20)}
            className="p-1 text-slate-400 hover:text-white cursor-pointer"
            title="Zoom In"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Tracks + Scrollable Timeline Area */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Left Track Headers */}
        <div
          className="shrink-0 bg-[#12151b] border-r border-[#242a35] flex flex-col overflow-hidden"
          style={{ width: TRACK_HEADER_W }}
        >
          <div
            className="shrink-0 border-b border-[#242a35] bg-[#0b0d10] px-3 flex items-center text-[10px] font-mono uppercase tracking-wider text-slate-500"
            style={{ height: RULER_H }}
          >
            Tracks ({project.tracks.length})
          </div>
          <div className="flex-1 overflow-y-auto">
            {project.tracks.map((track) => {
              const meta = getTrackMeta(track);
              return (
                <div
                  key={track.id}
                  style={{ height: TRACK_H }}
                  className="px-2.5 border-b border-[#242a35] flex items-center justify-between gap-1.5 bg-[#12151b]"
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    {meta.icon}
                    <span className="text-xs font-medium text-slate-200 truncate">
                      {track.name}
                    </span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => toggleTrackMute(track.id)}
                      title={track.muted ? 'Unmute Track' : 'Mute Track'}
                      className={`p-1 rounded cursor-pointer ${
                        track.muted
                          ? 'bg-rose-500/20 text-rose-400'
                          : 'text-slate-500 hover:text-slate-200'
                      }`}
                    >
                      {track.muted ? (
                        <VolumeX className="w-3.5 h-3.5" />
                      ) : (
                        <Volume2 className="w-3.5 h-3.5" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleTrackLock(track.id)}
                      title={track.locked ? 'Unlock Track' : 'Lock Track'}
                      className={`p-1 rounded cursor-pointer ${
                        track.locked
                          ? 'bg-amber-500/20 text-amber-400'
                          : 'text-slate-500 hover:text-slate-200'
                      }`}
                    >
                      {track.locked ? (
                        <Lock className="w-3.5 h-3.5" />
                      ) : (
                        <Unlock className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Right Scrollable Lanes + Ruler */}
        <div
          ref={scrollContainerRef}
          className="flex-1 overflow-auto relative bg-[#0b0d10]"
          onClick={() => selectClip(null)}
        >
          <div className="relative" style={{ width: timelineWidthPx, minHeight: '100%' }}>
            {/* Time Ruler */}
            <div
              onMouseDown={handleRulerMouseDown}
              style={{ height: RULER_H }}
              className="sticky top-0 z-20 bg-[#0e1116] border-b border-[#242a35] cursor-ew-resize select-none"
            >
              {ticks.map((sec) => (
                <div
                  key={sec}
                  className="absolute top-0 bottom-0 border-l border-[#242a35] pl-1 flex items-center"
                  style={{ left: msToPx(sec * 1000) }}
                >
                  <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                    {formatDuration(sec * 1000)}
                  </span>
                </div>
              ))}
            </div>

            {/* Track Lanes */}
            {project.tracks.map((track) => {
              const meta = getTrackMeta(track);
              return (
                <div
                  key={track.id}
                  style={{ height: TRACK_H }}
                  className={`relative border-b border-[#242a35]/80 ${
                    track.muted ? 'opacity-50' : ''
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
                        className={`absolute top-1.5 bottom-1.5 rounded-md border overflow-hidden transition-shadow select-none ${
                          track.locked ? 'cursor-not-allowed' : 'cursor-grab active:cursor-grabbing'
                        } ${isSelected ? meta.clipSelected : meta.clipBg}`}
                      >
                        {/* Audio waveform inside video/audio clips */}
                        {asset && asset.waveformPeaks.length > 0 && track.trackType !== 'text' && (
                          <ClipWaveform peaks={asset.waveformPeaks} color={meta.waveColor} />
                        )}

                        {/* Detected silence highlights */}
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
                              className="absolute inset-y-0 bg-amber-400/25 border-x border-amber-400/50 pointer-events-none"
                              title="Detected silence"
                            />
                          );
                        })}

                        {/* Clip Label */}
                        <div className="relative z-10 px-2 pt-1 flex items-center justify-between gap-1 pointer-events-none">
                          <span className="text-[11px] font-medium text-white truncate drop-shadow">
                            {clip.text?.content || clip.name}
                          </span>
                          {clip.audio.muted && track.trackType !== 'text' && (
                            <VolumeX className="w-3 h-3 text-rose-300 shrink-0" />
                          )}
                        </div>

                        {/* Left & Right Trim Handles */}
                        {!track.locked && (
                          <>
                            <div
                              onMouseDown={(e) => startClipDrag(e, 'trim-left', track, clip)}
                              className="absolute left-0 inset-y-0 w-2 cursor-ew-resize hover:bg-white/30 z-20"
                              title="Trim Start"
                            />
                            <div
                              onMouseDown={(e) => startClipDrag(e, 'trim-right', track, clip)}
                              className="absolute right-0 inset-y-0 w-2 cursor-ew-resize hover:bg-white/30 z-20"
                              title="Trim End"
                            />
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })}

            {/* Snap Indicator Line */}
            {drag?.snappedAtMs !== null && drag?.snappedAtMs !== undefined && (
              <div
                style={{ left: msToPx(drag.snappedAtMs) }}
                className="absolute top-0 bottom-0 w-px bg-amber-400 z-30 pointer-events-none"
              />
            )}

            {/* Playhead Needle */}
            <div
              style={{ left: msToPx(project.playheadMs) }}
              className="absolute top-0 bottom-0 w-[1.5px] bg-[#38bdf8] z-30 pointer-events-none"
            >
              <div className="w-3 h-3 -ml-[5.5px] bg-[#38bdf8] rotate-45 -mt-1.5 rounded-[1px] shadow" />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
