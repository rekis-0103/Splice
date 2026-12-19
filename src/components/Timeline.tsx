import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Copy,
  Magnet,
  Maximize2,
  MousePointer2,
  Music,
  Plus,
  Scissors,
  Trash2,
  Type,
  Unlink,
  Volume2,
  VolumeX,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useEditorStore } from '../store/useEditorStore';
import type { Clip, MediaAsset, SilenceSegment, Track } from '../types/splice';
import {
  collectSnapPoints,
  formatDuration,
  getClipDurationMs,
  getProjectDurationMs,
  snapTimeMs,
} from '../utils/timecode';
import {
  TEXT_PRESETS,
  subscribePointerDrag,
  type ActivePointerDrag,
  type SpliceDragPayload,
} from '../utils/dnd';

const RULER_H = 26;
const TRACK_H = 54;

interface WaveformProps {
  peaks: number[];
  color: string;
  mirrored?: boolean;
}

const ClipWaveform: React.FC<WaveformProps> = ({ peaks, color, mirrored }) => {
  if (!peaks || peaks.length === 0) return null;
  const maxBars = 96;
  const step = Math.max(1, Math.floor(peaks.length / maxBars));
  const sampled: number[] = [];
  for (let i = 0; i < peaks.length; i += step) {
    sampled.push(peaks[i]);
  }
  const w = sampled.length * 4;
  return (
    <svg
      viewBox={`0 0 ${w} 30`}
      preserveAspectRatio="none"
      className="absolute inset-x-0 bottom-0.5 h-7 w-full pointer-events-none opacity-85"
    >
      {sampled.map((peak, idx) => {
        const h = Math.max(2, Math.round(peak * (mirrored ? 26 : 24)));
        const y = mirrored ? Math.round((30 - h) / 2) : 30 - h;
        return (
          <rect
            key={idx}
            x={idx * 4 + 0.5}
            y={y}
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
  targetTrackId: string;
  snappedAtMs: number | null;
}

interface ExternalDropPreview {
  payload: SpliceDragPayload;
  targetTrackId: string | '__new__';
  startMs: number;
  durationMs: number;
  label: string;
  snappedAtMs: number | null;
}

interface TransitionHover {
  clipId: string;
  position: 'in' | 'out';
}

interface ContextMenuState {
  x: number;
  y: number;
  clip: Clip;
  track: Track;
  clickTimeMs: number;
}

type ClipVisualKind = 'video' | 'audio' | 'text';

function getClipKind(clip: Clip, asset?: MediaAsset): ClipVisualKind {
  if (clip.text) return 'text';
  if (asset?.mediaType === 'audio') return 'audio';
  return 'video';
}

function getKindStyle(kind: ClipVisualKind) {
  if (kind === 'audio') {
    return {
      clipBg: 'bg-[#14362C] border-[#225A49]',
      headerBar: 'bg-[#1B473A]',
      waveColor: '#48B88E',
      ghostBg: 'bg-[#2F9E66]/25 border-[#48B88E]',
    };
  }
  if (kind === 'text') {
    return {
      clipBg: 'bg-[#3D2B1A] border-[#614326]',
      headerBar: 'bg-[#4D3620]',
      waveColor: '#F2B56B',
      ghostBg: 'bg-[#D98A36]/25 border-[#F2B56B]',
    };
  }
  return {
    clipBg: 'bg-[#1B334E] border-[#2C527A]',
    headerBar: 'bg-[#244366]',
    waveColor: '#72AEEC',
    ghostBg: 'bg-[#3B82F6]/25 border-[#3B82F6]',
  };
}

function getPayloadKind(payload: SpliceDragPayload): ClipVisualKind {
  if (payload.kind === 'text-preset') return 'text';
  if (payload.kind === 'asset' && payload.mediaType === 'audio') return 'audio';
  return 'video';
}

export const Timeline: React.FC = () => {
  const project = useEditorStore((s) => s.project);
  const isPlaying = useEditorStore((s) => s.isPlaying);
  const selectedClipId = useEditorStore((s) => s.selectedClipId);
  const zoomPxPerSec = useEditorStore((s) => s.zoomPxPerSec);
  const snapEnabled = useEditorStore((s) => s.snapEnabled);
  const timelineTool = useEditorStore((s) => s.timelineTool);
  const detectedSilences = useEditorStore((s) => s.detectedSilences);

  const selectClip = useEditorStore((s) => s.selectClip);
  const setPlayheadMs = useEditorStore((s) => s.setPlayheadMs);
  const setTimelineTool = useEditorStore((s) => s.setTimelineTool);
  const splitAtPlayhead = useEditorStore((s) => s.splitAtPlayhead);
  const splitClipAt = useEditorStore((s) => s.splitClipAt);
  const duplicateClip = useEditorStore((s) => s.duplicateClip);
  const deleteSelectedClip = useEditorStore((s) => s.deleteSelectedClip);
  const toggleSnap = useEditorStore((s) => s.toggleSnap);
  const setZoomPxPerSec = useEditorStore((s) => s.setZoomPxPerSec);
  const addTrack = useEditorStore((s) => s.addTrack);
  const moveClip = useEditorStore((s) => s.moveClip);
  const trimClip = useEditorStore((s) => s.trimClip);
  const addAssetToTimeline = useEditorStore((s) => s.addAssetToTimeline);
  const addTextClip = useEditorStore((s) => s.addTextClip);
  const addTransition = useEditorStore((s) => s.addTransition);
  const detachAudio = useEditorStore((s) => s.detachAudio);
  const updateClipAudio = useEditorStore((s) => s.updateClipAudio);
  const showToast = useEditorStore((s) => s.showToast);

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const trackRowRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const clipElRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const didDragRef = useRef(false);

  const [drag, setDrag] = useState<DragState | null>(null);
  const [dropPreview, setDropPreview] = useState<ExternalDropPreview | null>(null);
  const [transitionHover, setTransitionHover] = useState<TransitionHover | null>(null);
  const [bladeHover, setBladeHover] = useState<{ clipId: string; timeMs: number } | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  // Latest state refs for pointer-drag subscription (avoids stale closures)
  const projectRef = useRef(project);
  projectRef.current = project;
  const zoomRef = useRef(zoomPxPerSec);
  zoomRef.current = zoomPxPerSec;
  const snapRef = useRef(snapEnabled);
  snapRef.current = snapEnabled;

  // Close context menu on outside click or Escape
  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setContextMenu(null);
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [contextMenu]);

  // Auto-follow playhead while playing so it never scrolls off-screen
  useEffect(() => {
    if (!isPlaying) return;
    const container = scrollContainerRef.current;
    if (!container) return;
    const playheadPx = (project.playheadMs / 1000) * zoomPxPerSec;
    const visibleW = container.clientWidth;
    if (visibleW <= 100) return;
    if (playheadPx > container.scrollLeft + visibleW - 48) {
      container.scrollLeft = Math.max(0, playheadPx - visibleW * 0.25);
    } else if (playheadPx < container.scrollLeft) {
      container.scrollLeft = Math.max(0, playheadPx - 48);
    }
  }, [isPlaying, project.playheadMs, zoomPxPerSec]);

  // Unified free layers: newest layers on top, no segregated Text / Video / Audio walls
  const orderedTracks = useMemo(() => {
    return [...project.tracks].reverse();
  }, [project.tracks]);

  const dragExtentMs = drag
    ? Math.max(
        0,
        drag.origTimelineStartMs +
          drag.currentDeltaMs +
          getClipDurationMs(drag.clip) +
          15000
      )
    : 0;
  const totalDurationMs = Math.max(60000, getProjectDurationMs(project) + 30000, dragExtentMs);
  const timelineWidthPx = Math.max(1200, Math.ceil((totalDurationMs / 1000) * zoomPxPerSec));

  const msToPx = (ms: number) => (ms / 1000) * zoomPxPerSec;
  const pxToMs = (px: number, zoom = zoomPxPerSec) => Math.max(0, Math.round((px / zoom) * 1000));

  const assetMap = useMemo(() => {
    const m = new Map<string, MediaAsset>();
    for (const a of project.assets) m.set(a.id, a);
    return m;
  }, [project.assets]);

  const clientXToTimelineMs = (clientX: number, zoom = zoomPxPerSec) => {
    const container = scrollContainerRef.current;
    if (!container) return 0;
    const rect = container.getBoundingClientRect();
    const x = clientX - rect.left + container.scrollLeft;
    return pxToMs(x, zoom);
  };

  // Universal hit-test: ANY unlocked track row accepts ANY clip type, or '__new__' in empty space
  const findAnyTrackAtY = (clientY: number, fallbackId: string | '__new__'): string => {
    let firstTop = Number.POSITIVE_INFINITY;
    let lastBottom = Number.NEGATIVE_INFINITY;

    for (const track of projectRef.current.tracks) {
      const el = trackRowRefs.current.get(track.id);
      if (!el) continue;
      const rect = el.getBoundingClientRect();
      if (rect.top < firstTop) firstTop = rect.top;
      if (rect.bottom > lastBottom) lastBottom = rect.bottom;

      if (!track.locked && clientY >= rect.top && clientY <= rect.bottom) {
        return track.id;
      }
    }

    if (lastBottom > 0 && clientY > lastBottom + 4) {
      return '__new__';
    }
    if (firstTop < Number.POSITIVE_INFINITY && clientY < firstTop - 8) {
      return '__new__';
    }
    return fallbackId;
  };

  // Pointer-based drag-and-drop receiver from Left Resource Hub (100% reliable in Tauri v2 WebView2)
  useEffect(() => {
    const resolveTransitionHit = (x: number, y: number): TransitionHover | null => {
      for (const [clipId, el] of clipElRefs.current.entries()) {
        const rect = el.getBoundingClientRect();
        if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
          const pos: 'in' | 'out' = x - rect.left < rect.width / 2 ? 'in' : 'out';
          return { clipId, position: pos };
        }
      }
      return null;
    };

    const computeDropTarget = (state: ActivePointerDrag): ExternalDropPreview | null => {
      const container = scrollContainerRef.current;
      if (!container) return null;
      const rect = container.getBoundingClientRect();
      if (
        state.x < rect.left ||
        state.x > rect.right ||
        state.y < rect.top ||
        state.y > rect.bottom
      ) {
        return null;
      }

      const proj = projectRef.current;
      const zoom = zoomRef.current;
      const itemDurMs = Math.max(500, state.payload.durationMs);
      let startMs = clientXToTimelineMs(state.x, zoom);
      let snappedAtMs: number | null = null;

      if (snapRef.current) {
        const snapPoints = collectSnapPoints(proj);
        const thresholdMs = Math.round((10 / zoom) * 1000);
        const snapStart = snapTimeMs(startMs, snapPoints, thresholdMs);
        const snapEnd = snapTimeMs(startMs + itemDurMs, snapPoints, thresholdMs);
        const startDist =
          snapStart.snappedTo !== null
            ? Math.abs(startMs - snapStart.snappedTo)
            : Number.POSITIVE_INFINITY;
        const endDist =
          snapEnd.snappedTo !== null
            ? Math.abs(startMs + itemDurMs - snapEnd.snappedTo)
            : Number.POSITIVE_INFINITY;

        if (startDist <= endDist && snapStart.snappedTo !== null) {
          startMs = snapStart.snappedMs;
          snappedAtMs = snapStart.snappedTo;
        } else if (snapEnd.snappedTo !== null) {
          startMs = Math.max(0, snapEnd.snappedMs - itemDurMs);
          snappedAtMs = snapEnd.snappedTo;
        }
      }

      const targetTrackId = findAnyTrackAtY(state.y, '__new__');
      return {
        payload: state.payload,
        targetTrackId,
        startMs,
        durationMs: itemDurMs,
        label: state.payload.kind === 'asset' ? state.payload.name : state.payload.label,
        snappedAtMs,
      };
    };

    return subscribePointerDrag(
      (state) => {
        if (!state) {
          setDropPreview(null);
          setTransitionHover(null);
          return;
        }
        if (state.payload.kind === 'transition') {
          setDropPreview(null);
          setTransitionHover(resolveTransitionHit(state.x, state.y));
          return;
        }
        setTransitionHover(null);
        setDropPreview(computeDropTarget(state));
      },
      async (finalState) => {
        setDropPreview(null);
        setTransitionHover(null);

        if (finalState.payload.kind === 'transition') {
          const hit = resolveTransitionHit(finalState.x, finalState.y);
          if (hit) {
            await addTransition(
              hit.clipId,
              hit.position,
              finalState.payload.transitionType,
              finalState.payload.durationMs
            );
            showToast(
              `Applied ${finalState.payload.label} (${hit.position === 'in' ? 'In' : 'Out'})`
            );
          }
          return;
        }

        const target = computeDropTarget(finalState);
        if (!target) return;

        const payload = finalState.payload;
        if (payload.kind === 'asset') {
          const asset = projectRef.current.assets.find((a) => a.id === payload.assetId);
          if (!asset) return;
          await addAssetToTimeline(asset, target.startMs, target.targetTrackId);
        } else if (payload.kind === 'text-preset') {
          const preset =
            TEXT_PRESETS.find((p) => p.id === payload.presetId) ?? TEXT_PRESETS[0];
          await addTextClip(preset.content, {
            timelineStartMs: target.startMs,
            trackId: target.targetTrackId,
            durationMs: preset.durationMs,
            style: preset.style,
            name: preset.label,
          });
        }
      }
    );
  }, [addAssetToTimeline, addTextClip, addTransition, showToast]);

  // Ruler scrub handling
  const updatePlayheadFromClientX = (clientX: number, syncBackend: boolean) => {
    setPlayheadMs(clientXToTimelineMs(clientX), syncBackend);
  };

  const handleRulerMouseDown = (e: React.MouseEvent) => {
    e.stopPropagation();
    didDragRef.current = true;
    updatePlayheadFromClientX(e.clientX, false);
    const onMove = (ev: MouseEvent) => updatePlayheadFromClientX(ev.clientX, false);
    const onUp = (ev: MouseEvent) => {
      updatePlayheadFromClientX(ev.clientX, true);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.setTimeout(() => {
        didDragRef.current = false;
      }, 0);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // Clip drag (free horizontal + free vertical across ANY layer) & trim handlers
  const startClipDrag = (
    e: React.MouseEvent,
    mode: DragState['mode'],
    track: Track,
    clip: Clip
  ) => {
    if (e.button !== 0) return;
    e.stopPropagation();

    // Blade tool: click anywhere on unlocked clip to slice right there
    if (timelineTool === 'blade' && mode === 'move') {
      if (track.locked) return;
      const clickMs = clientXToTimelineMs(e.clientX);
      splitClipAt(clip.id, clickMs);
      return;
    }

    selectClip(clip.id, track.id);
    if (track.locked) return;

    const snapPoints = collectSnapPoints(project, clip.id);
    const thresholdMs = Math.round((10 / zoomPxPerSec) * 1000);
    const clipDurMs = getClipDurationMs(clip);
    const speed = clip.speed > 0 ? clip.speed : 1;
    const asset = clip.assetId ? assetMap.get(clip.assetId) : undefined;
    const maxSourceOutMs =
      asset && (asset.mediaType === 'video' || asset.mediaType === 'audio') && asset.durationMs > 0
        ? asset.durationMs
        : null;

    const initial: DragState = {
      mode,
      clip,
      track,
      startX: e.clientX,
      origTimelineStartMs: clip.timelineStartMs,
      origSourceInMs: clip.sourceInMs,
      origSourceOutMs: clip.sourceOutMs,
      currentDeltaMs: 0,
      targetTrackId: track.id,
      snappedAtMs: null,
    };
    setDrag(initial);

    let latestState = initial;
    let movedEnough = false;

    const onMove = (ev: MouseEvent) => {
      const dxPx = ev.clientX - initial.startX;
      if (Math.abs(dxPx) > 3) movedEnough = true;
      let deltaMs = Math.round((dxPx / zoomPxPerSec) * 1000);
      let snappedAtMs: number | null = null;
      let targetTrackId = initial.track.id;

      if (mode === 'move') {
        if (snapEnabled) {
          const candidateStart = Math.max(0, initial.origTimelineStartMs + deltaMs);
          const candidateEnd = candidateStart + clipDurMs;
          const snapStart = snapTimeMs(candidateStart, snapPoints, thresholdMs);
          const snapEnd = snapTimeMs(candidateEnd, snapPoints, thresholdMs);

          const startDist =
            snapStart.snappedTo !== null
              ? Math.abs(candidateStart - snapStart.snappedTo)
              : Number.POSITIVE_INFINITY;
          const endDist =
            snapEnd.snappedTo !== null
              ? Math.abs(candidateEnd - snapEnd.snappedTo)
              : Number.POSITIVE_INFINITY;

          if (startDist <= endDist && snapStart.snappedTo !== null) {
            deltaMs = snapStart.snappedMs - initial.origTimelineStartMs;
            snappedAtMs = snapStart.snappedTo;
          } else if (snapEnd.snappedTo !== null) {
            const alignedStart = Math.max(0, snapEnd.snappedMs - clipDurMs);
            deltaMs = alignedStart - initial.origTimelineStartMs;
            snappedAtMs = snapEnd.snappedTo;
          }
        }
        // Universal vertical move: any clip can move to ANY unlocked track or '__new__'
        targetTrackId = findAnyTrackAtY(ev.clientY, track.id);
        if (targetTrackId !== initial.track.id) movedEnough = true;
      } else if (mode === 'trim-left') {
        const minDeltaBySource = -Math.round(initial.origSourceInMs / speed);
        const minDelta = Math.max(-initial.origTimelineStartMs, minDeltaBySource);
        const maxDelta = clipDurMs - 100;
        deltaMs = Math.max(minDelta, Math.min(maxDelta, deltaMs));
        if (snapEnabled) {
          const candidateStart = Math.max(0, initial.origTimelineStartMs + deltaMs);
          const snap = snapTimeMs(candidateStart, snapPoints, thresholdMs);
          if (snap.snappedTo !== null) {
            const snappedDelta = snap.snappedMs - initial.origTimelineStartMs;
            if (snappedDelta >= minDelta && snappedDelta <= maxDelta) {
              deltaMs = snappedDelta;
              snappedAtMs = snap.snappedTo;
            }
          }
        }
      } else if (mode === 'trim-right') {
        const minDelta = -(clipDurMs - 100);
        const maxDelta =
          maxSourceOutMs !== null
            ? Math.round((maxSourceOutMs - initial.origSourceOutMs) / speed)
            : Number.POSITIVE_INFINITY;
        deltaMs = Math.max(minDelta, Math.min(maxDelta, deltaMs));
        if (snapEnabled) {
          const candidateEnd = initial.origTimelineStartMs + clipDurMs + deltaMs;
          const snap = snapTimeMs(candidateEnd, snapPoints, thresholdMs);
          if (snap.snappedTo !== null) {
            const snappedDelta = snap.snappedMs - (initial.origTimelineStartMs + clipDurMs);
            if (snappedDelta >= minDelta && snappedDelta <= maxDelta) {
              deltaMs = snappedDelta;
              snappedAtMs = snap.snappedTo;
            }
          }
        }
      }

      latestState = { ...initial, currentDeltaMs: deltaMs, targetTrackId, snappedAtMs };
      setDrag(latestState);
    };

    const onUp = async () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (movedEnough) {
        didDragRef.current = true;
        window.setTimeout(() => {
          didDragRef.current = false;
        }, 0);
      }
      const finalDrag = latestState;
      setDrag(null);

      const trackChanged = finalDrag.targetTrackId !== track.id;
      if (Math.abs(finalDrag.currentDeltaMs) < 10 && !trackChanged) return;

      if (mode === 'move') {
        const newStart = Math.max(0, finalDrag.origTimelineStartMs + finalDrag.currentDeltaMs);
        await moveClip(clip.id, newStart, finalDrag.targetTrackId);
        if (trackChanged && finalDrag.targetTrackId !== '__new__') {
          selectClip(clip.id, finalDrag.targetTrackId);
        }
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
        let newSourceOutMs = Math.max(
          finalDrag.origSourceInMs + 100,
          Math.round(finalDrag.origSourceOutMs + finalDrag.currentDeltaMs * speed)
        );
        if (maxSourceOutMs !== null) {
          newSourceOutMs = Math.min(maxSourceOutMs, newSourceOutMs);
        }
        await trimClip(clip.id, { newSourceOutMs });
      }
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // Ctrl+Wheel zoom on timeline
  const handleWheel = (e: React.WheelEvent) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 15 : -15;
      setZoomPxPerSec(zoomPxPerSec + delta);
    }
  };

  const fitTimelineZoom = () => {
    const container = scrollContainerRef.current;
    if (!container) return;
    const availW = Math.max(400, container.clientWidth - 40);
    const durSec = Math.max(10, getProjectDurationMs(project) / 1000);
    setZoomPxPerSec(Math.round(availW / durSec));
  };

  // Compute ruler ticks
  const tickStepSec = zoomPxPerSec >= 120 ? 1 : zoomPxPerSec >= 55 ? 2 : 5;
  const totalSecs = Math.ceil(totalDurationMs / 1000);
  const ticks: number[] = [];
  for (let s = 0; s <= totalSecs; s += tickStepSec) {
    ticks.push(s);
  }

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
      widthPx: Math.max(24, msToPx(durationMs)),
      durationMs,
    };
  };

  const activeSnapMs = drag?.snappedAtMs ?? dropPreview?.snappedAtMs ?? null;

  return (
    <section aria-label="Timeline" className="flex-1 bg-[#131316] flex flex-col min-h-0">
      {/* Pro NLE Timeline Toolbar */}
      <div className="h-9 shrink-0 px-2.5 border-b border-[#25252C] bg-[#131316] flex items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          {/* Select / Blade Tool Switcher */}
          <div className="flex items-center bg-[#0B0B0D] border border-[#25252C] rounded-[4px] p-0.5 mr-1">
            <button
              type="button"
              onClick={() => setTimelineTool('select')}
              title="Select & Move Tool (V)"
              aria-label="Select tool"
              aria-pressed={timelineTool === 'select'}
              className={`h-6 px-2 rounded-[3px] text-[11px] flex items-center gap-1 transition-colors ${
                timelineTool === 'select'
                  ? 'bg-[#3B82F6] text-white'
                  : 'text-[#8B8B96] hover:text-[#ECECF1]'
              }`}
            >
              <MousePointer2 className="w-3 h-3" />
              <span className="hidden sm:inline">Select</span>
            </button>
            <button
              type="button"
              onClick={() => setTimelineTool('blade')}
              title="Blade / Razor Split Tool (B)"
              aria-label="Blade tool"
              aria-pressed={timelineTool === 'blade'}
              className={`h-6 px-2 rounded-[3px] text-[11px] flex items-center gap-1 transition-colors ${
                timelineTool === 'blade'
                  ? 'bg-[#E5484D] text-white'
                  : 'text-[#8B8B96] hover:text-[#ECECF1]'
              }`}
            >
              <Scissors className="w-3 h-3" />
              <span className="hidden sm:inline">Blade</span>
            </button>
          </div>

          <button
            type="button"
            onClick={splitAtPlayhead}
            title="Split at Playhead (S)"
            aria-label="Split clip at playhead"
            className="h-6 px-2 rounded-[4px] hover:bg-[#232329] text-[11px] text-[#ECECF1] flex items-center gap-1 transition-colors"
          >
            <Scissors className="w-3 h-3 text-[#9C9CA7]" />
            <span>Split</span>
          </button>

          <button
            type="button"
            onClick={() => selectedClipId && duplicateClip(selectedClipId)}
            disabled={!selectedClipId}
            title="Duplicate Selected Clip (Ctrl+D)"
            aria-label="Duplicate selected clip"
            className="h-6 w-6 rounded-[4px] hover:bg-[#232329] disabled:opacity-30 text-[#9C9CA7] hover:text-[#ECECF1] flex items-center justify-center transition-colors"
          >
            <Copy className="w-3 h-3" />
          </button>

          <button
            type="button"
            onClick={deleteSelectedClip}
            disabled={!selectedClipId}
            title="Delete Selected Clip (Del)"
            aria-label="Delete selected clip"
            className="h-6 w-6 rounded-[4px] hover:bg-[#232329] disabled:opacity-30 text-[#9C9CA7] hover:text-[#E5484D] flex items-center justify-center transition-colors"
          >
            <Trash2 className="w-3 h-3" />
          </button>

          <div className="h-4 w-px bg-[#25252C] mx-1" />

          <button
            type="button"
            onClick={toggleSnap}
            title="Toggle Magnetic Snapping"
            aria-label="Toggle magnetic snap"
            aria-pressed={snapEnabled}
            className={`h-6 px-2 rounded-[4px] border text-[11px] flex items-center gap-1 transition-colors ${
              snapEnabled
                ? 'bg-[#3B82F6]/20 border-[#3B82F6]/40 text-[#8AB4F8]'
                : 'border-transparent hover:bg-[#232329] text-[#8B8B96] hover:text-[#ECECF1]'
            }`}
          >
            <Magnet className="w-3 h-3" />
            <span>Snap</span>
          </button>

          <div className="h-4 w-px bg-[#25252C] mx-1" />

          {/* Single Universal Add Layer Button */}
          <button
            type="button"
            onClick={() => addTrack('video')}
            aria-label="Add timeline layer"
            title="Add New Free Layer"
            className="h-6 px-2 rounded-[4px] hover:bg-[#232329] text-[11px] font-medium text-[#9C9CA7] hover:text-[#ECECF1] flex items-center gap-1 transition-colors"
          >
            <Plus className="w-3 h-3" />
            <span>Layer</span>
          </button>
        </div>

        {/* Zoom Controls */}
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={fitTimelineZoom}
            title="Zoom to Fit Timeline"
            aria-label="Zoom to fit timeline"
            className="h-6 w-6 rounded-[4px] hover:bg-[#232329] text-[#8B8B96] hover:text-[#ECECF1] flex items-center justify-center"
          >
            <Maximize2 className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => setZoomPxPerSec(zoomPxPerSec - 20)}
            aria-label="Zoom out timeline"
            title="Zoom Out"
            className="h-6 w-6 rounded-[4px] hover:bg-[#232329] text-[#8B8B96] hover:text-[#ECECF1] flex items-center justify-center"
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
            className="h-6 w-6 rounded-[4px] hover:bg-[#232329] text-[#8B8B96] hover:text-[#ECECF1] flex items-center justify-center"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Full-Width Free Multi-Layer Timeline Canvas (Zero segregated track headers) */}
      <div
        ref={scrollContainerRef}
        onWheel={handleWheel}
        className="flex-1 overflow-auto relative bg-[#0B0B0D]"
        onClick={(e) => {
          if (didDragRef.current) return;
          selectClip(null);
          const rect = e.currentTarget.getBoundingClientRect();
          const x = e.clientX - rect.left + e.currentTarget.scrollLeft;
          if (x >= 0) {
            setPlayheadMs(pxToMs(x), true);
          }
        }}
      >
        <div
          className="relative"
          style={{ width: timelineWidthPx, minHeight: '100%' }}
        >
          {/* Sticky Top Time Ruler */}
          <div
            onMouseDown={handleRulerMouseDown}
            onClick={(e) => e.stopPropagation()}
            style={{ height: RULER_H, width: timelineWidthPx }}
            className="sticky top-0 z-30 bg-[#131316] border-b border-[#25252C] cursor-ew-resize select-none"
          >
            {ticks.map((sec) => {
              const leftPx = msToPx(sec * 1000);
              const subStepPx = msToPx((tickStepSec * 1000) / 5);
              return (
                <React.Fragment key={sec}>
                  <div
                    className="absolute bottom-0 h-3 border-l border-[#3A3A44] pointer-events-none"
                    style={{ left: leftPx }}
                  >
                    <span className="absolute -top-2.5 left-1 font-mono text-[9px] text-[#8B8B96] tabular-nums whitespace-nowrap">
                      {formatDuration(sec * 1000)}
                    </span>
                  </div>
                  {[1, 2, 3, 4].map((sub) => (
                    <div
                      key={sub}
                      className="absolute bottom-0 h-1.5 border-l border-[#232329] pointer-events-none"
                      style={{ left: leftPx + sub * subStepPx }}
                    />
                  ))}
                </React.Fragment>
              );
            })}
          </div>

          {/* Universal Free Layer Rows */}
          {orderedTracks.map((track) => {
            const isMoveTarget =
              drag?.mode === 'move' &&
              drag.targetTrackId === track.id &&
              drag.track.id !== track.id;
            const isExternalTarget = dropPreview?.targetTrackId === track.id;
            const dropGhostStyle = dropPreview
              ? getKindStyle(getPayloadKind(dropPreview.payload))
              : null;
            const moveGhostStyle = drag
              ? getKindStyle(
                  getClipKind(
                    drag.clip,
                    drag.clip.assetId ? assetMap.get(drag.clip.assetId) : undefined
                  )
                )
              : null;

            return (
              <div
                key={track.id}
                ref={(el) => {
                  if (el) trackRowRefs.current.set(track.id, el);
                  else trackRowRefs.current.delete(track.id);
                }}
                style={{ height: TRACK_H, width: timelineWidthPx }}
                className={`relative border-b border-[#1C1C22] transition-colors ${
                  track.muted ? 'opacity-45' : ''
                } ${isMoveTarget || isExternalTarget ? 'bg-[#3B82F6]/10' : 'bg-[#0B0B0D]'}`}
              >
                {/* Clips on this universal layer */}
                {track.clips.map((clip) => {
                  const isMovingToOtherTrack =
                    drag?.mode === 'move' &&
                    drag.clip.id === clip.id &&
                    drag.targetTrackId !== track.id;

                  const { leftPx, widthPx } = renderClipGeometry(clip);
                  const isSelected = selectedClipId === clip.id;
                  const asset = clip.assetId ? assetMap.get(clip.assetId) : undefined;
                  const clipKind = getClipKind(clip, asset);
                  const style = getKindStyle(clipKind);
                  const silences: SilenceSegment[] = clip.assetId
                    ? detectedSilences[clip.assetId] ?? []
                    : [];
                  const trHover =
                    transitionHover?.clipId === clip.id ? transitionHover.position : null;

                  return (
                    <div
                      key={clip.id}
                      ref={(el) => {
                        if (el) clipElRefs.current.set(clip.id, el);
                        else clipElRefs.current.delete(clip.id);
                      }}
                      onMouseDown={(e) => startClipDrag(e, 'move', track, clip)}
                      onMouseMove={(e) => {
                        if (timelineTool === 'blade' && !track.locked) {
                          setBladeHover({
                            clipId: clip.id,
                            timeMs: clientXToTimelineMs(e.clientX),
                          });
                        } else if (bladeHover?.clipId === clip.id) {
                          setBladeHover(null);
                        }
                      }}
                      onMouseLeave={() => {
                        if (bladeHover?.clipId === clip.id) setBladeHover(null);
                      }}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (timelineTool !== 'blade') {
                          selectClip(clip.id, track.id);
                        }
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        selectClip(clip.id, track.id);
                        setContextMenu({
                          x: e.clientX,
                          y: e.clientY,
                          clip,
                          track,
                          clickTimeMs: clientXToTimelineMs(e.clientX),
                        });
                      }}
                      style={{ left: leftPx, width: widthPx }}
                      className={`absolute top-1 bottom-1 rounded-[4px] border overflow-hidden select-none ${
                        track.locked
                          ? 'cursor-not-allowed'
                          : timelineTool === 'blade'
                            ? 'cursor-crosshair'
                            : 'cursor-grab active:cursor-grabbing'
                      } ${style.clipBg} ${
                        isSelected
                          ? 'border-[#ECECF1] ring-1 ring-[#ECECF1]/80 z-10 shadow-md'
                          : 'hover:border-[#52525E]'
                      } ${isMovingToOtherTrack ? 'opacity-25' : ''}`}
                    >
                      {/* Top Clip Label Bar */}
                      <div
                        className={`relative z-10 h-4 px-1.5 flex items-center justify-between gap-1 pointer-events-none ${style.headerBar}`}
                      >
                        <div className="flex items-center gap-1 min-w-0">
                          {clipKind === 'text' && (
                            <Type className="w-2.5 h-2.5 text-[#F2B56B] shrink-0" />
                          )}
                          {clipKind === 'audio' && (
                            <Music className="w-2.5 h-2.5 text-[#5FD19E] shrink-0" />
                          )}
                          <span className="text-[10px] font-medium text-[#ECECF1] truncate leading-none">
                            {clip.text?.content || clip.name}
                          </span>
                        </div>
                        {clip.audio.muted && clipKind !== 'text' && (
                          <VolumeX className="w-2.5 h-2.5 text-[#E5484D] shrink-0" />
                        )}
                      </div>

                      {/* Audio Waveform */}
                      {asset && asset.waveformPeaks.length > 0 && clipKind !== 'text' && (
                        <ClipWaveform
                          peaks={asset.waveformPeaks}
                          color={style.waveColor}
                          mirrored={clipKind === 'audio'}
                        />
                      )}

                      {/* Transition Drop Edge Highlight */}
                      {trHover && (
                        <div
                          className={`absolute inset-y-0 w-1/3 bg-[#3B82F6]/40 border-[#3B82F6] pointer-events-none z-25 ${
                            trHover === 'in' ? 'left-0 border-r-2' : 'right-0 border-l-2'
                          }`}
                        />
                      )}

                      {/* Transition In / Out Diagonal Indicators */}
                      {clip.transitionIn && clip.transitionIn.durationMs > 0 && (
                        <svg
                          viewBox="0 0 100 100"
                          preserveAspectRatio="none"
                          style={{
                            width: Math.min(
                              widthPx * 0.45,
                              Math.max(12, msToPx(clip.transitionIn.durationMs))
                            ),
                          }}
                          className="absolute left-0 top-4 bottom-0 h-[calc(100%-16px)] pointer-events-none z-10"
                          aria-hidden="true"
                        >
                          <polygon points="0,100 100,0 0,0" fill="rgba(236, 236, 241, 0.16)" />
                          <line
                            x1="0"
                            y1="100"
                            x2="100"
                            y2="0"
                            stroke="rgba(236, 236, 241, 0.5)"
                            strokeWidth="2"
                          />
                        </svg>
                      )}
                      {clip.transitionOut && clip.transitionOut.durationMs > 0 && (
                        <svg
                          viewBox="0 0 100 100"
                          preserveAspectRatio="none"
                          style={{
                            width: Math.min(
                              widthPx * 0.45,
                              Math.max(12, msToPx(clip.transitionOut.durationMs))
                            ),
                          }}
                          className="absolute right-0 top-4 bottom-0 h-[calc(100%-16px)] pointer-events-none z-10"
                          aria-hidden="true"
                        >
                          <polygon points="0,0 100,0 100,100" fill="rgba(236, 236, 241, 0.16)" />
                          <line
                            x1="0"
                            y1="0"
                            x2="100"
                            y2="100"
                            stroke="rgba(236, 236, 241, 0.5)"
                            strokeWidth="2"
                          />
                        </svg>
                      )}

                      {/* Keyframe Diamonds */}
                      {clip.keyframes && clip.keyframes.length > 0 && (
                        <div className="absolute inset-x-0 bottom-0.5 h-2.5 pointer-events-none z-15">
                          {clip.keyframes.map((kf, kIdx) => (
                            <div
                              key={`${kf.property}-${kf.timeMs}-${kIdx}`}
                              style={{
                                left: Math.max(4, Math.min(widthPx - 6, msToPx(kf.timeMs))),
                              }}
                              className="absolute bottom-0.5 -ml-1 w-1.5 h-1.5 rotate-45 bg-[#3B82F6] border border-[#0B0B0D]"
                              title={`${kf.property} @ ${formatDuration(kf.timeMs)}`}
                            />
                          ))}
                        </div>
                      )}

                      {/* Blade Hover Cut Guide */}
                      {timelineTool === 'blade' && bladeHover?.clipId === clip.id && (
                        <div
                          style={{
                            left: Math.max(0, msToPx(bladeHover.timeMs - clip.timelineStartMs)),
                          }}
                          className="absolute inset-y-0 w-[1.5px] bg-[#E5484D] pointer-events-none z-30"
                        />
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

                      {/* Left & Right Trim Handles */}
                      {!track.locked && timelineTool === 'select' && (
                        <>
                          <div
                            onMouseDown={(e) => startClipDrag(e, 'trim-left', track, clip)}
                            className="group/trim absolute left-0 inset-y-0 w-2 cursor-ew-resize z-20 flex items-center justify-center hover:bg-[#ECECF1]/20"
                            title="Trim Start"
                          >
                            <span
                              className={`w-[2px] h-5 rounded-full bg-[#ECECF1] transition-opacity ${
                                isSelected
                                  ? 'opacity-85'
                                  : 'opacity-0 group-hover/trim:opacity-90'
                              }`}
                            />
                          </div>
                          <div
                            onMouseDown={(e) => startClipDrag(e, 'trim-right', track, clip)}
                            className="group/trim absolute right-0 inset-y-0 w-2 cursor-ew-resize z-20 flex items-center justify-center hover:bg-[#ECECF1]/20"
                            title="Trim End"
                          >
                            <span
                              className={`w-[2px] h-5 rounded-full bg-[#ECECF1] transition-opacity ${
                                isSelected
                                  ? 'opacity-85'
                                  : 'opacity-0 group-hover/trim:opacity-90'
                              }`}
                            />
                          </div>
                        </>
                      )}
                    </div>
                  );
                })}

                {/* Live Floating Timecode / Duration Badge for Active Drag/Trim */}
                {drag &&
                  ((drag.mode === 'move' && drag.targetTrackId === track.id) ||
                    (drag.mode !== 'move' && drag.track.id === track.id)) && (
                    <div
                      style={{
                        left: renderClipGeometry(drag.clip).leftPx,
                      }}
                      className="absolute -top-4 px-1.5 py-0.5 rounded-[3px] bg-[#0B0B0D]/95 border border-[#3B82F6]/80 font-mono text-[9px] text-[#ECECF1] whitespace-nowrap pointer-events-none z-40 shadow-lg tabular-nums"
                    >
                      {formatDuration(
                        drag.mode === 'move'
                          ? Math.max(0, drag.origTimelineStartMs + drag.currentDeltaMs)
                          : drag.mode === 'trim-left'
                            ? Math.max(0, drag.origTimelineStartMs + drag.currentDeltaMs)
                            : drag.clip.timelineStartMs
                      )}{' '}
                      · {(renderClipGeometry(drag.clip).durationMs / 1000).toFixed(1)}s
                    </div>
                  )}

                {/* Live Ghost Preview when moving an existing clip vertically onto THIS layer */}
                {isMoveTarget && drag && moveGhostStyle && (
                  <div
                    style={{
                      left: msToPx(Math.max(0, drag.origTimelineStartMs + drag.currentDeltaMs)),
                      width: Math.max(24, msToPx(getClipDurationMs(drag.clip))),
                    }}
                    className={`absolute top-1 bottom-1 rounded-[4px] border-2 border-dashed pointer-events-none z-25 px-1.5 py-0.5 ${moveGhostStyle.ghostBg}`}
                  >
                    <span className="text-[10px] font-medium text-[#ECECF1] truncate block">
                      {drag.clip.text?.content || drag.clip.name}
                    </span>
                  </div>
                )}

                {/* Live Ghost Preview when dragging new Media / Audio / Text from Left Hub */}
                {isExternalTarget && dropPreview && dropGhostStyle && (
                  <div
                    style={{
                      left: msToPx(dropPreview.startMs),
                      width: Math.max(28, msToPx(dropPreview.durationMs)),
                    }}
                    className={`absolute top-1 bottom-1 rounded-[4px] border-2 border-dashed pointer-events-none z-25 px-2 flex items-center ${dropGhostStyle.ghostBg}`}
                  >
                    <span className="text-[10px] font-medium text-[#ECECF1] truncate">
                      {dropPreview.label} · {formatDuration(dropPreview.startMs)}
                    </span>
                  </div>
                )}
              </div>
            );
          })}

          {/* Open Drop Area to Auto-Create a New Layer */}
          <div
            style={{ width: timelineWidthPx }}
            className={`relative h-14 border-b border-dashed border-[#1E1E24] flex items-center px-4 text-[10px] text-[#585864] transition-colors ${
              dropPreview?.targetTrackId === '__new__' ||
              (drag?.mode === 'move' && drag.targetTrackId === '__new__')
                ? 'bg-[#3B82F6]/15 text-[#8AB4F8]'
                : ''
            }`}
          >
            {dropPreview?.targetTrackId === '__new__' ? (
              <div
                style={{
                  left: msToPx(dropPreview.startMs),
                  width: Math.max(28, msToPx(dropPreview.durationMs)),
                }}
                className="absolute top-1.5 bottom-1.5 rounded-[4px] border-2 border-dashed border-[#3B82F6] bg-[#3B82F6]/25 px-2 flex items-center pointer-events-none"
              >
                <span className="text-[10px] font-medium text-[#ECECF1] truncate">
                  + New Layer: {dropPreview.label} · {formatDuration(dropPreview.startMs)}
                </span>
              </div>
            ) : drag?.mode === 'move' && drag.targetTrackId === '__new__' ? (
              <div
                style={{
                  left: msToPx(Math.max(0, drag.origTimelineStartMs + drag.currentDeltaMs)),
                  width: Math.max(28, msToPx(getClipDurationMs(drag.clip))),
                }}
                className="absolute top-1.5 bottom-1.5 rounded-[4px] border-2 border-dashed border-[#3B82F6] bg-[#3B82F6]/25 px-2 flex items-center pointer-events-none"
              >
                <span className="text-[10px] font-medium text-[#ECECF1] truncate">
                  + New Layer: {drag.clip.text?.content || drag.clip.name}
                </span>
              </div>
            ) : (
              <span>Drag video, audio, or text anywhere on the timeline</span>
            )}
          </div>

          {/* Snap Indicator Line */}
          {activeSnapMs !== null && (
            <div
              style={{ left: msToPx(activeSnapMs) }}
              className="absolute top-0 bottom-0 w-px bg-[#D99B26] z-30 pointer-events-none"
            />
          )}

          {/* Broadcast Red Playhead Needle + Draggable Pentagon Scrub Cap */}
          <div
            style={{ left: msToPx(project.playheadMs) }}
            className="absolute top-0 bottom-0 w-[1.5px] bg-[#E5484D] z-35 pointer-events-none"
          >
            <svg
              width="13"
              height="14"
              viewBox="0 0 11 12"
              onMouseDown={handleRulerMouseDown}
              className="absolute top-0 -left-[5.75px] block pointer-events-auto cursor-ew-resize"
              aria-hidden="true"
            >
              <polygon points="0,0 11,0 11,7 5.5,12 0,7" fill="#E5484D" />
            </svg>
          </div>
        </div>
      </div>

      {/* Right-Click Clip Context Menu */}
      {contextMenu && (
        <div
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onMouseDown={(e) => e.stopPropagation()}
          className="fixed z-50 w-44 rounded-[5px] bg-[#19191D] border border-[#35353F] shadow-2xl py-1 text-[11px] text-[#ECECF1]"
        >
          <button
            type="button"
            onClick={() => {
              splitClipAt(contextMenu.clip.id, contextMenu.clickTimeMs);
              setContextMenu(null);
            }}
            className="w-full px-2.5 py-1.5 hover:bg-[#2C2C34] flex items-center gap-2 text-left"
          >
            <Scissors className="w-3.5 h-3.5 text-[#9C9CA7]" />
            <span>Split Here</span>
          </button>
          <button
            type="button"
            onClick={() => {
              duplicateClip(contextMenu.clip.id);
              setContextMenu(null);
            }}
            className="w-full px-2.5 py-1.5 hover:bg-[#2C2C34] flex items-center gap-2 text-left"
          >
            <Copy className="w-3.5 h-3.5 text-[#9C9CA7]" />
            <span>Duplicate</span>
          </button>
          {!contextMenu.clip.text &&
            assetMap.get(contextMenu.clip.assetId ?? '')?.mediaType === 'video' && (
              <button
                type="button"
                onClick={() => {
                  detachAudio(contextMenu.clip.id);
                  setContextMenu(null);
                }}
                className="w-full px-2.5 py-1.5 hover:bg-[#2C2C34] flex items-center gap-2 text-left"
              >
                <Unlink className="w-3.5 h-3.5 text-[#9C9CA7]" />
                <span>Detach Audio</span>
              </button>
            )}
          {!contextMenu.clip.text && (
            <button
              type="button"
              onClick={() => {
                updateClipAudio(contextMenu.clip.id, {
                  ...contextMenu.clip.audio,
                  muted: !contextMenu.clip.audio.muted,
                });
                setContextMenu(null);
              }}
              className="w-full px-2.5 py-1.5 hover:bg-[#2C2C34] flex items-center gap-2 text-left"
            >
              {contextMenu.clip.audio.muted ? (
                <Volume2 className="w-3.5 h-3.5 text-[#9C9CA7]" />
              ) : (
                <VolumeX className="w-3.5 h-3.5 text-[#9C9CA7]" />
              )}
              <span>{contextMenu.clip.audio.muted ? 'Unmute Clip' : 'Mute Clip'}</span>
            </button>
          )}
          <div className="my-1 border-t border-[#25252C]" />
          <button
            type="button"
            onClick={() => {
              selectClip(contextMenu.clip.id, contextMenu.track.id);
              deleteSelectedClip();
              setContextMenu(null);
            }}
            className="w-full px-2.5 py-1.5 hover:bg-[#E5484D]/15 text-[#F08083] flex items-center gap-2 text-left"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Delete Clip</span>
          </button>
        </div>
      )}
    </section>
  );
};
