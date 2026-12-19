import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Frame,
  Move,
  Pause,
  Play,
  SkipBack,
  SkipForward,
} from 'lucide-react';
import { useEditorStore } from '../store/useEditorStore';
import {
  captureFrameAsBase64,
  captureStoryboardAsBase64,
  computeClipGainAtTime,
  getActiveAudibleClipsAtTime,
  renderFrameToCanvas,
  type MediaElementMap,
} from '../utils/compositor';
import { formatTimecode, getClipEndMs, getProjectDurationMs } from '../utils/timecode';
import { resolveMediaSrc, submitFrameCapture, subscribeToTauriEvents } from '../api/bridge';

export const PreviewPlayer: React.FC = () => {
  const project = useEditorStore((s) => s.project);
  const selectedClipId = useEditorStore((s) => s.selectedClipId);
  const isPlaying = useEditorStore((s) => s.isPlaying);
  const togglePlay = useEditorStore((s) => s.togglePlay);
  const stepFrame = useEditorStore((s) => s.stepFrame);
  const jumpStart = useEditorStore((s) => s.jumpStart);
  const jumpEnd = useEditorStore((s) => s.jumpEnd);
  const updateTextOverlay = useEditorStore((s) => s.updateTextOverlay);
  const updateClipTransform = useEditorStore((s) => s.updateClipTransform);

  const [viewerZoom, setViewerZoom] = useState<'fit' | '50' | '75' | '100'>('fit');
  const [showSafeGuides, setShowSafeGuides] = useState(false);
  const [liveTextPos, setLiveTextPos] = useState<{ clipId: string; x: number; y: number } | null>(
    null
  );
  const [liveTransformPos, setLiveTransformPos] = useState<{
    clipId: string;
    x: number;
    y: number;
  } | null>(null);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const mediaElementsRef = useRef<MediaElementMap>(new Map());
  const audioCtxRef = useRef<AudioContext | null>(null);
  const gainNodesRef = useRef<Map<string, GainNode>>(new Map());
  const liveTextPosRef = useRef(liveTextPos);
  liveTextPosRef.current = liveTextPos;
  const liveTransformPosRef = useRef(liveTransformPos);
  liveTransformPosRef.current = liveTransformPos;
  const projectRef = useRef(project);
  projectRef.current = project;

  // Maintain hidden HTMLVideoElement / HTMLImageElement pool for imported assets
  useEffect(() => {
    let cancelled = false;
    const pool = mediaElementsRef.current;
    const currentIds = new Set(project.assets.map((a) => a.id));

    for (const [id, el] of pool.entries()) {
      if (!currentIds.has(id)) {
        if (el instanceof HTMLMediaElement) {
          el.pause();
          el.src = '';
        }
        pool.delete(id);
      }
    }

    for (const asset of project.assets) {
      if (pool.has(asset.id)) continue;
      resolveMediaSrc(asset.proxyPath || asset.path, asset.id).then((src) => {
        if (cancelled || !src) return;
        if (asset.mediaType === 'image') {
          const img = new Image();
          img.crossOrigin = 'anonymous';
          img.src = src;
          pool.set(asset.id, img);
        } else if (asset.mediaType === 'audio') {
          const audio = document.createElement('audio');
          audio.crossOrigin = 'anonymous';
          audio.preload = 'auto';
          audio.src = src;
          pool.set(asset.id, audio);
        } else {
          const video = document.createElement('video');
          video.crossOrigin = 'anonymous';
          video.preload = 'auto';
          video.playsInline = true;
          video.src = src;
          pool.set(asset.id, video);
        }
      });
    }

    return () => {
      cancelled = true;
    };
  }, [project.assets]);

  // Attach Web Audio API gain nodes on first play for volume/mute/fade control
  const ensureAudioNode = (assetId: string, mediaEl: HTMLMediaElement): GainNode | null => {
    if (typeof window === 'undefined' || !('AudioContext' in window)) return null;
    if (!audioCtxRef.current) {
      audioCtxRef.current = new AudioContext();
    }
    const ctx = audioCtxRef.current;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    let gain = gainNodesRef.current.get(assetId);
    if (!gain) {
      try {
        const src = ctx.createMediaElementSource(mediaEl);
        gain = ctx.createGain();
        src.connect(gain);
        gain.connect(ctx.destination);
        gainNodesRef.current.set(assetId, gain);
      } catch {
        return null;
      }
    }
    return gain;
  };

  // Sync media elements (play/pause/seek/volume) and render 60fps canvas
  useEffect(() => {
    let rafId = 0;
    let lastTs = performance.now();

    const tick = (now: number) => {
      const dtMs = Math.min(100, now - lastTs);
      lastTs = now;

      const state = useEditorStore.getState();
      const proj = state.project;
      let currentMs = proj.playheadMs;

      if (state.isPlaying) {
        const totalMs = Math.max(5000, getProjectDurationMs(proj));
        currentMs += dtMs;
        if (currentMs >= totalMs) {
          currentMs = totalMs;
          state.setPlaying(false);
        }
        state.setPlayheadMs(currentMs, false);
      }

      const activeIds = new Set<string>();
      const audibleClips = getActiveAudibleClipsAtTime(proj, currentMs);
      for (const { track, clip, sourceTimeMs } of audibleClips) {
        if (!clip.assetId) continue;
        const el = mediaElementsRef.current.get(clip.assetId);
        if (el instanceof HTMLMediaElement) {
          activeIds.add(clip.assetId);
          const targetSec = sourceTimeMs / 1000;
          if (Math.abs(el.currentTime - targetSec) > (state.isPlaying ? 0.25 : 0.04)) {
            try {
              el.currentTime = targetSec;
            } catch {
              // ignore seek errors before metadata loads
            }
          }
          el.playbackRate = Math.max(0.25, Math.min(4, clip.speed || 1));

          const gainVal = computeClipGainAtTime(clip, track.muted, currentMs);
          if (state.isPlaying) {
            const gainNode = ensureAudioNode(clip.assetId, el);
            if (gainNode && audioCtxRef.current) {
              gainNode.gain.setValueAtTime(gainVal, audioCtxRef.current.currentTime);
            } else {
              el.volume = Math.max(0, Math.min(1, gainVal));
              el.muted = gainVal <= 0.001;
            }
            if (el.paused) {
              el.play().catch(() => {});
            }
          } else if (!el.paused) {
            el.pause();
          }
        }
      }

      for (const [id, el] of mediaElementsRef.current.entries()) {
        if (!activeIds.has(id) && el instanceof HTMLMediaElement && !el.paused) {
          el.pause();
        }
      }

      const canvas = canvasRef.current;
      if (canvas) {
        const ctx = canvas.getContext('2d');
        if (ctx) {
          // Apply live drag preview override without polluting undo history
          let renderProj = proj;
          const liveText = liveTextPosRef.current;
          const liveTr = liveTransformPosRef.current;
          if (liveText || liveTr) {
            renderProj = {
              ...proj,
              tracks: proj.tracks.map((t) => ({
                ...t,
                clips: t.clips.map((c) => {
                  if (liveText && c.id === liveText.clipId && c.text) {
                    return { ...c, text: { ...c.text, x: liveText.x, y: liveText.y } };
                  }
                  if (liveTr && c.id === liveTr.clipId) {
                    return { ...c, transform: { ...c.transform, x: liveTr.x, y: liveTr.y } };
                  }
                  return c;
                }),
              })),
            };
          }
          renderFrameToCanvas(
            ctx,
            canvas.width,
            canvas.height,
            renderProj,
            currentMs,
            mediaElementsRef.current
          );
        }
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, []);

  // CRITICAL AI Vision Bridge: respond to Tauri frame & storyboard capture requests
  useEffect(() => {
    let cleanup: (() => void) | null = null;

    subscribeToTauriEvents({
      onCaptureFrame: async (req) => {
        try {
          const result = await captureFrameAsBase64(
            projectRef.current,
            req.timestampMs,
            req.maxWidth ?? 960,
            mediaElementsRef.current
          );
          await submitFrameCapture({
            requestId: req.requestId,
            imageBase64: result.imageBase64,
            width: result.width,
            height: result.height,
          });
        } catch (err) {
          await submitFrameCapture({
            requestId: req.requestId,
            imageBase64: '',
            width: 0,
            height: 0,
            error: String(err),
          });
        }
      },
      onCaptureStoryboard: async (req) => {
        try {
          const result = await captureStoryboardAsBase64(
            projectRef.current,
            req.startMs,
            req.endMs,
            req.count || 6,
            req.tileWidth || 320,
            mediaElementsRef.current
          );
          await submitFrameCapture({
            requestId: req.requestId,
            imageBase64: result.imageBase64,
            width: result.width,
            height: result.height,
          });
        } catch (err) {
          await submitFrameCapture({
            requestId: req.requestId,
            imageBase64: '',
            width: 0,
            height: 0,
            error: String(err),
          });
        }
      },
    }).then((unsub) => {
      cleanup = unsub;
    });

    return () => {
      cleanup?.();
    };
  }, []);

  // Find selected text or video clip if visible at current playhead (for direct canvas drag)
  const activeSelectedText = (() => {
    if (!selectedClipId) return null;
    for (const track of project.tracks) {
      if (track.muted) continue;
      for (const clip of track.clips) {
        if (
          clip.id === selectedClipId &&
          clip.text &&
          project.playheadMs >= clip.timelineStartMs &&
          project.playheadMs <= getClipEndMs(clip)
        ) {
          return clip;
        }
      }
    }
    return null;
  })();

  const activeSelectedVideo = (() => {
    if (!selectedClipId || activeSelectedText) return null;
    for (const track of project.tracks) {
      if (track.muted) continue;
      for (const clip of track.clips) {
        if (
          clip.id === selectedClipId &&
          !clip.text &&
          project.playheadMs >= clip.timelineStartMs &&
          project.playheadMs <= getClipEndMs(clip)
        ) {
          const asset = clip.assetId
            ? project.assets.find((a) => a.id === clip.assetId)
            : undefined;
          if (asset?.mediaType === 'audio') return null;
          return clip;
        }
      }
    }
    return null;
  })();

  const handleTextOverlayDrag = (e: React.MouseEvent) => {
    if (!activeSelectedText || !activeSelectedText.text || !stageRef.current) return;
    e.preventDefault();
    e.stopPropagation();

    const rect = stageRef.current.getBoundingClientRect();
    const baseText = activeSelectedText.text;
    const clipId = activeSelectedText.id;
    let latestX = baseText.x;
    let latestY = baseText.y;

    const onMove = (ev: MouseEvent) => {
      const nx = Math.max(0.05, Math.min(0.95, (ev.clientX - rect.left) / rect.width));
      const ny = Math.max(0.05, Math.min(0.95, (ev.clientY - rect.top) / rect.height));
      latestX = Math.round(nx * 100) / 100;
      latestY = Math.round(ny * 100) / 100;
      setLiveTextPos({ clipId, x: latestX, y: latestY });
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      setLiveTextPos(null);
      if (latestX !== baseText.x || latestY !== baseText.y) {
        updateTextOverlay(clipId, {
          ...baseText,
          x: latestX,
          y: latestY,
        });
      }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const handleVideoCanvasDrag = (e: React.MouseEvent) => {
    if (!activeSelectedVideo || !stageRef.current) return;
    e.preventDefault();

    const rect = stageRef.current.getBoundingClientRect();
    const projW = project.settings.width || 1920;
    const projH = project.settings.height || 1080;
    const startX = e.clientX;
    const startY = e.clientY;
    const baseTr = activeSelectedVideo.transform;
    const clipId = activeSelectedVideo.id;
    let latestX = baseTr.x;
    let latestY = baseTr.y;

    const onMove = (ev: MouseEvent) => {
      const dx = ((ev.clientX - startX) / Math.max(1, rect.width)) * projW;
      const dy = ((ev.clientY - startY) / Math.max(1, rect.height)) * projH;
      latestX = Math.round(baseTr.x + dx);
      latestY = Math.round(baseTr.y + dy);
      setLiveTransformPos({ clipId, x: latestX, y: latestY });
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      setLiveTransformPos(null);
      if (latestX !== baseTr.x || latestY !== baseTr.y) {
        updateClipTransform(clipId, {
          ...baseTr,
          x: latestX,
          y: latestY,
        });
      }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const totalDuration = getProjectDurationMs(project);
  const zoomScale = viewerZoom === 'fit' ? 1 : Number(viewerZoom) / 100;

  return (
    <section aria-label="Preview Monitor" className="flex-1 min-w-0 bg-[#131316] flex flex-col">
      {/* Pro Viewer Top Bar */}
      <div className="h-8 shrink-0 bg-[#131316] border-b border-[#25252C] px-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-[11px] font-semibold text-[#ECECF1]">Player</span>
          <span className="font-mono text-[10px] text-[#6F6F7A] tabular-nums">
            {project.settings.width}×{project.settings.height}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowSafeGuides((v) => !v)}
            title="Toggle Title Safe Guides"
            aria-label="Toggle title safe guides"
            aria-pressed={showSafeGuides}
            className={`h-5 px-1.5 rounded-[3px] text-[10px] flex items-center gap-1 border transition-colors ${
              showSafeGuides
                ? 'bg-[#3B82F6]/20 border-[#3B82F6]/50 text-[#8AB4F8]'
                : 'border-transparent text-[#8B8B96] hover:text-[#ECECF1] hover:bg-[#232329]'
            }`}
          >
            <Frame className="w-3 h-3" />
            <span>Safe</span>
          </button>

          <select
            aria-label="Preview zoom"
            value={viewerZoom}
            onChange={(e) => setViewerZoom(e.target.value as 'fit' | '50' | '75' | '100')}
            className="h-5 rounded-[3px] bg-[#19191D] border border-[#25252C] px-1.5 text-[10px] font-mono text-[#D8D8E0]"
          >
            <option value="fit">Fit</option>
            <option value="50">50%</option>
            <option value="75">75%</option>
            <option value="100">100%</option>
          </select>
        </div>
      </div>

      {/* Recessed Matte Viewport */}
      <div className="flex-1 min-h-0 flex items-center justify-center p-3 bg-[#0B0B0D] overflow-hidden">
        <div
          ref={stageRef}
          style={{
            transform: viewerZoom === 'fit' ? undefined : `scale(${zoomScale})`,
          }}
          className="relative max-w-full max-h-full aspect-video bg-black rounded-[2px] border border-[#25252C] overflow-hidden flex items-center justify-center shadow-2xl"
        >
          <canvas
            ref={canvasRef}
            width={1280}
            height={720}
            onMouseDown={activeSelectedVideo ? handleVideoCanvasDrag : undefined}
            className={`w-full h-full object-contain block ${
              activeSelectedVideo ? 'cursor-move' : ''
            }`}
          />

          {/* Broadcast Safe-Area Guides */}
          {showSafeGuides && (
            <div className="absolute inset-0 pointer-events-none">
              <div className="absolute inset-[5%] border border-white/15" />
              <div className="absolute inset-[10%] border border-dashed border-white/20" />
              <div className="absolute top-1/2 inset-x-0 h-px bg-white/10" />
              <div className="absolute left-1/2 inset-y-0 w-px bg-white/10" />
            </div>
          )}

          {/* Direct Text Positioning Handle (clear of text letters; coords badge appears above on hover/drag) */}
          {activeSelectedText && activeSelectedText.text && (
            <div
              onMouseDown={handleTextOverlayDrag}
              title="Drag to reposition text on screen"
              style={{
                left: `${
                  (liveTextPos?.clipId === activeSelectedText.id
                    ? liveTextPos.x
                    : activeSelectedText.text.x) * 100
                }%`,
                top: `${
                  (liveTextPos?.clipId === activeSelectedText.id
                    ? liveTextPos.y
                    : activeSelectedText.text.y) * 100
                }%`,
              }}
              className="absolute -translate-x-1/2 -translate-y-1/2 min-w-[96px] min-h-[38px] px-4 py-2 border border-dashed border-[#3B82F6]/80 hover:border-[#3B82F6] bg-transparent hover:bg-[#3B82F6]/5 rounded-[3px] cursor-move group"
            >
              <div
                className={`absolute -top-6 left-1/2 -translate-x-1/2 px-1.5 py-0.5 rounded-[3px] bg-[#0B0B0D]/90 border border-[#3B82F6]/70 flex items-center gap-1 pointer-events-none transition-opacity ${
                  liveTextPos?.clipId === activeSelectedText.id
                    ? 'opacity-100'
                    : 'opacity-0 group-hover:opacity-100'
                }`}
              >
                <Move className="w-2.5 h-2.5 text-[#3B82F6]" />
                <span className="text-[10px] font-mono text-[#ECECF1] whitespace-nowrap tabular-nums">
                  {Math.round(
                    (liveTextPos?.clipId === activeSelectedText.id
                      ? liveTextPos.x
                      : activeSelectedText.text.x) * 100
                  )}
                  %,{' '}
                  {Math.round(
                    (liveTextPos?.clipId === activeSelectedText.id
                      ? liveTextPos.y
                      : activeSelectedText.text.y) * 100
                  )}
                  %
                </span>
              </div>
            </div>
          )}

          {/* Live Video Transform Position Badge while dragging video on canvas */}
          {liveTransformPos && activeSelectedVideo && liveTransformPos.clipId === activeSelectedVideo.id && (
            <div className="absolute bottom-2 left-1/2 -translate-x-1/2 px-2 py-0.5 rounded-[3px] bg-[#0B0B0D]/85 border border-[#3B82F6]/60 font-mono text-[10px] text-[#ECECF1] pointer-events-none tabular-nums">
              X {liveTransformPos.x}px · Y {liveTransformPos.y}px
            </div>
          )}
        </div>
      </div>

      {/* Pro Transport Bar */}
      <div className="h-10 shrink-0 bg-[#131316] border-t border-[#25252C] px-3 flex items-center justify-between gap-2">
        <div className="font-mono text-[12px] font-medium tabular-nums">
          <span className="text-[#3B82F6]">{formatTimecode(project.playheadMs)}</span>
          <span className="text-[#585864] mx-1.5">/</span>
          <span className="text-[#8B8B96]">{formatTimecode(totalDuration)}</span>
        </div>

        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={jumpStart}
            title="Jump to Start (Home)"
            aria-label="Jump to start"
            className="h-7 w-7 rounded-[4px] text-[#9C9CA7] hover:text-[#ECECF1] hover:bg-[#232329] flex items-center justify-center transition-colors"
          >
            <SkipBack className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={() => stepFrame(-1)}
            title="Previous Frame (Left Arrow)"
            aria-label="Previous frame"
            className="h-7 w-7 rounded-[4px] text-[#9C9CA7] hover:text-[#ECECF1] hover:bg-[#232329] flex items-center justify-center transition-colors"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={togglePlay}
            title="Play / Pause (Space)"
            aria-label={isPlaying ? 'Pause' : 'Play'}
            className="h-7 w-10 mx-1 rounded-[4px] bg-[#2C2C34] hover:bg-[#3A3A44] text-[#ECECF1] border border-[#3F3F4A] flex items-center justify-center transition-colors"
          >
            {isPlaying ? (
              <Pause className="w-3.5 h-3.5 fill-current" />
            ) : (
              <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
            )}
          </button>

          <button
            type="button"
            onClick={() => stepFrame(1)}
            title="Next Frame (Right Arrow)"
            aria-label="Next frame"
            className="h-7 w-7 rounded-[4px] text-[#9C9CA7] hover:text-[#ECECF1] hover:bg-[#232329] flex items-center justify-center transition-colors"
          >
            <ChevronRight className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={jumpEnd}
            title="Jump to End (End)"
            aria-label="Jump to end"
            className="h-7 w-7 rounded-[4px] text-[#9C9CA7] hover:text-[#ECECF1] hover:bg-[#232329] flex items-center justify-center transition-colors"
          >
            <SkipForward className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="text-[10px] font-mono text-[#6F6F7A] tabular-nums">
          {project.settings.fps} fps · {Math.round(project.settings.sampleRate / 1000)}kHz
        </div>
      </div>
    </section>
  );
};
