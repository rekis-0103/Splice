import React, { useEffect, useRef } from 'react';
import {
  ChevronLeft,
  ChevronRight,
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
  getActiveClipsAtTime,
  renderFrameToCanvas,
  type MediaElementMap,
} from '../utils/compositor';
import { formatTimecode, getProjectDurationMs } from '../utils/timecode';
import { resolveMediaSrc, submitFrameCapture, subscribeToTauriEvents } from '../api/bridge';

export const PreviewPlayer: React.FC = () => {
  const project = useEditorStore((s) => s.project);
  const isPlaying = useEditorStore((s) => s.isPlaying);
  const togglePlay = useEditorStore((s) => s.togglePlay);
  const stepFrame = useEditorStore((s) => s.stepFrame);
  const jumpStart = useEditorStore((s) => s.jumpStart);
  const jumpEnd = useEditorStore((s) => s.jumpEnd);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const mediaElementsRef = useRef<MediaElementMap>(new Map());
  const audioCtxRef = useRef<AudioContext | null>(null);
  const gainNodesRef = useRef<Map<string, GainNode>>(new Map());
  const projectRef = useRef(project);
  projectRef.current = project;

  // Maintain hidden HTMLVideoElement / HTMLImageElement pool for imported assets
  useEffect(() => {
    let cancelled = false;
    const pool = mediaElementsRef.current;
    const currentIds = new Set(project.assets.map((a) => a.id));

    for (const [id, el] of pool.entries()) {
      if (!currentIds.has(id)) {
        if (el instanceof HTMLVideoElement) {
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
  const ensureAudioNode = (assetId: string, video: HTMLVideoElement): GainNode | null => {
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
        const src = ctx.createMediaElementSource(video);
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
      const activeClips = getActiveClipsAtTime(proj, currentMs);
      for (const { track, clip, sourceTimeMs } of activeClips) {
        if (!clip.assetId) continue;
        const el = mediaElementsRef.current.get(clip.assetId);
        if (el instanceof HTMLVideoElement) {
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
        if (!activeIds.has(id) && el instanceof HTMLVideoElement && !el.paused) {
          el.pause();
        }
      }

      const canvas = canvasRef.current;
      if (canvas) {
        const ctx = canvas.getContext('2d');
        if (ctx) {
          renderFrameToCanvas(
            ctx,
            canvas.width,
            canvas.height,
            proj,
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

  const totalDuration = getProjectDurationMs(project);

  return (
    <section aria-label="Preview Monitor" className="flex-1 min-w-0 bg-[#0E0E10] flex flex-col">
      {/* Recessed Matte Viewport */}
      <div className="flex-1 min-h-0 flex items-center justify-center p-3 overflow-hidden">
        <div className="relative max-w-full max-h-full aspect-video bg-black rounded-[2px] border border-[#27272C] overflow-hidden flex items-center justify-center">
          <canvas
            ref={canvasRef}
            width={1280}
            height={720}
            className="w-full h-full object-contain block"
          />
        </div>
      </div>

      {/* Pro Transport Bar */}
      <div className="h-9 shrink-0 bg-[#151517] border-t border-[#27272C] px-3 flex items-center justify-between gap-2">
        <div className="font-mono text-[13px] font-medium tabular-nums">
          <span className="text-[#EAEAEF]">{formatTimecode(project.playheadMs)}</span>
          <span className="text-[#767680] mx-1.5">/</span>
          <span className="text-[#767680]">{formatTimecode(totalDuration)}</span>
        </div>

        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={jumpStart}
            title="Jump to Start (Home)"
            aria-label="Jump to start"
            className="h-7 w-7 rounded-[3px] text-[#9E9EA8] hover:text-[#EAEAEF] hover:bg-[#232327] flex items-center justify-center transition-colors"
          >
            <SkipBack className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={() => stepFrame(-1)}
            title="Previous Frame"
            aria-label="Previous frame"
            className="h-7 w-7 rounded-[3px] text-[#9E9EA8] hover:text-[#EAEAEF] hover:bg-[#232327] flex items-center justify-center transition-colors"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={togglePlay}
            title="Play / Pause (Space)"
            aria-label={isPlaying ? 'Pause' : 'Play'}
            className="h-7 w-9 mx-0.5 rounded-[3px] bg-[#2C2C31] hover:bg-[#38383F] text-[#EAEAEF] border border-[#3E3E46] flex items-center justify-center transition-colors"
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
            title="Next Frame"
            aria-label="Next frame"
            className="h-7 w-7 rounded-[3px] text-[#9E9EA8] hover:text-[#EAEAEF] hover:bg-[#232327] flex items-center justify-center transition-colors"
          >
            <ChevronRight className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={jumpEnd}
            title="Jump to End (End)"
            aria-label="Jump to end"
            className="h-7 w-7 rounded-[3px] text-[#9E9EA8] hover:text-[#EAEAEF] hover:bg-[#232327] flex items-center justify-center transition-colors"
          >
            <SkipForward className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="text-[11px] font-mono text-[#8A8A94] tabular-nums">
          16:9 · {Math.round(project.settings.sampleRate / 1000)}kHz
        </div>
      </div>
    </section>
  );
};
