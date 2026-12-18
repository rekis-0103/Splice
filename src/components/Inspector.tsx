import React from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  AudioWaveform,
  Clock,
  Scissors,
  Sliders,
  Sparkles,
  Type,
  Unlink,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useEditorStore } from '../store/useEditorStore';
import { formatDuration, formatTimecode, getClipDurationMs } from '../utils/timecode';
import type { Clip, Track } from '../types/splice';

export const Inspector: React.FC = () => {
  const project = useEditorStore((s) => s.project);
  const selectedClipId = useEditorStore((s) => s.selectedClipId);
  const detectedSilences = useEditorStore((s) => s.detectedSilences);
  const isDetectingSilence = useEditorStore((s) => s.isDetectingSilence);

  const setClipSpeed = useEditorStore((s) => s.setClipSpeed);
  const updateTextOverlay = useEditorStore((s) => s.updateTextOverlay);
  const updateClipAudio = useEditorStore((s) => s.updateClipAudio);
  const detachAudio = useEditorStore((s) => s.detachAudio);
  const detectSilenceForClip = useEditorStore((s) => s.detectSilenceForClip);
  const autoCutSilencesForClip = useEditorStore((s) => s.autoCutSilencesForClip);

  let selectedTrack: Track | null = null;
  let selectedClip: Clip | null = null;
  for (const t of project.tracks) {
    const found = t.clips.find((c) => c.id === selectedClipId);
    if (found) {
      selectedTrack = t;
      selectedClip = found;
      break;
    }
  }

  if (!selectedClip || !selectedTrack) {
    return (
      <aside className="w-80 shrink-0 bg-[#12151b] border-l border-[#242a35] flex flex-col">
        <div className="px-3.5 py-2.5 border-b border-[#242a35] flex items-center gap-2">
          <Sliders className="w-3.5 h-3.5 text-[#38bdf8]" />
          <h2 className="text-xs font-semibold text-white">Inspector</h2>
        </div>
        <div className="flex-1 p-4 flex flex-col items-center justify-center text-center gap-2">
          <div className="w-10 h-10 rounded-lg bg-[#181c24] border border-[#242a35] flex items-center justify-center">
            <Sliders className="w-5 h-5 text-slate-500" />
          </div>
          <p className="text-xs font-medium text-slate-300">No Clip Selected</p>
          <p className="text-[11px] text-slate-500 max-w-[200px]">
            Select a video, audio, or text clip on the timeline to edit timing, audio, or typography.
          </p>
          <div className="mt-4 w-full p-3 rounded-lg bg-[#181c24] border border-[#242a35] text-left space-y-1.5">
            <div className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold">
              Project Settings
            </div>
            <div className="flex justify-between text-xs font-mono text-slate-300">
              <span className="text-slate-500">Resolution</span>
              <span>
                {project.settings.width}×{project.settings.height}
              </span>
            </div>
            <div className="flex justify-between text-xs font-mono text-slate-300">
              <span className="text-slate-500">Frame Rate</span>
              <span>{project.settings.fps} fps</span>
            </div>
            <div className="flex justify-between text-xs font-mono text-slate-300">
              <span className="text-slate-500">Audio Rate</span>
              <span>{project.settings.sampleRate} Hz</span>
            </div>
          </div>
        </div>
      </aside>
    );
  }

  const clip = selectedClip;
  const durationMs = getClipDurationMs(clip);
  const isTextClip = selectedTrack.trackType === 'text' || Boolean(clip.text);
  const isAudioCapable = selectedTrack.trackType === 'video' || selectedTrack.trackType === 'audio';
  const silences = clip.assetId ? detectedSilences[clip.assetId] ?? [] : [];

  return (
    <aside className="w-80 shrink-0 bg-[#12151b] border-l border-[#242a35] flex flex-col min-h-0">
      <div className="px-3.5 py-2.5 border-b border-[#242a35] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Sliders className="w-3.5 h-3.5 text-[#38bdf8] shrink-0" />
          <h2 className="text-xs font-semibold text-white truncate" title={clip.name}>
            {clip.name}
          </h2>
        </div>
        <span className="px-1.5 py-0.5 rounded bg-[#181c24] border border-[#242a35] font-mono text-[10px] uppercase text-slate-400">
          {selectedTrack.trackType}
        </span>
      </div>

      <div className="flex-1 overflow-y-auto p-3.5 space-y-4">
        {/* Timing Section */}
        <div className="space-y-2.5 pb-3.5 border-b border-[#242a35]">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            <Clock className="w-3.5 h-3.5 text-[#38bdf8]" />
            <span>Timing</span>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div className="p-2 rounded bg-[#0b0d10] border border-[#242a35]">
              <div className="text-[10px] text-slate-500">Start</div>
              <div className="font-mono text-xs text-slate-200 tabular-nums mt-0.5">
                {formatTimecode(clip.timelineStartMs)}
              </div>
            </div>
            <div className="p-2 rounded bg-[#0b0d10] border border-[#242a35]">
              <div className="text-[10px] text-slate-500">Duration</div>
              <div className="font-mono text-xs text-slate-200 tabular-nums mt-0.5">
                {formatDuration(durationMs)}
              </div>
            </div>
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-400">Speed</span>
              <span className="font-mono text-[#38bdf8] tabular-nums">{clip.speed.toFixed(2)}x</span>
            </div>
            <input
              type="range"
              min={0.25}
              max={4}
              step={0.05}
              value={clip.speed}
              onChange={(e) => setClipSpeed(clip.id, parseFloat(e.target.value))}
              className="w-full"
            />
            <div className="flex gap-1">
              {[0.5, 1, 1.5, 2].map((spd) => (
                <button
                  key={spd}
                  type="button"
                  onClick={() => setClipSpeed(clip.id, spd)}
                  className={`flex-1 py-0.5 rounded text-[10px] font-mono border transition-colors cursor-pointer ${
                    Math.abs(clip.speed - spd) < 0.01
                      ? 'bg-[#38bdf8]/20 border-[#38bdf8] text-[#38bdf8]'
                      : 'bg-[#181c24] border-[#242a35] text-slate-400 hover:text-white'
                  }`}
                >
                  {spd}x
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Text / Subtitle Controls */}
        {isTextClip && clip.text && (
          <div className="space-y-3 pb-3.5 border-b border-[#242a35]">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              <Type className="w-3.5 h-3.5 text-[#6366f1]" />
              <span>Text &amp; Subtitles</span>
            </div>

            <div className="space-y-1">
              <label className="text-[11px] text-slate-400">Content</label>
              <textarea
                rows={3}
                value={clip.text.content}
                onChange={(e) =>
                  updateTextOverlay(clip.id, { ...clip.text!, content: e.target.value })
                }
                className="w-full rounded-md bg-[#0b0d10] border border-[#242a35] focus:border-[#38bdf8] focus:outline-none p-2 text-xs text-white resize-none"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="text-[11px] text-slate-400">Font</label>
                <select
                  value={clip.text.fontFamily}
                  onChange={(e) =>
                    updateTextOverlay(clip.id, { ...clip.text!, fontFamily: e.target.value })
                  }
                  className="w-full h-8 rounded bg-[#0b0d10] border border-[#242a35] px-2 text-xs text-slate-200 focus:outline-none focus:border-[#38bdf8]"
                >
                  <option value="Inter">Inter</option>
                  <option value="JetBrains Mono">JetBrains Mono</option>
                  <option value="Georgia">Georgia</option>
                  <option value="Arial">Arial</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-slate-400">Size (px)</label>
                <input
                  type="number"
                  min={14}
                  max={160}
                  value={clip.text.fontSize}
                  onChange={(e) =>
                    updateTextOverlay(clip.id, {
                      ...clip.text!,
                      fontSize: Math.max(14, Math.min(160, Number(e.target.value) || 48)),
                    })
                  }
                  className="w-full h-8 rounded bg-[#0b0d10] border border-[#242a35] px-2 font-mono text-xs text-slate-200 focus:outline-none focus:border-[#38bdf8]"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="text-[11px] text-slate-400">Text Color</label>
                <div className="flex items-center gap-1.5 bg-[#0b0d10] border border-[#242a35] rounded px-2 h-8">
                  <input
                    type="color"
                    value={clip.text.color.startsWith('#') ? clip.text.color : '#ffffff'}
                    onChange={(e) =>
                      updateTextOverlay(clip.id, { ...clip.text!, color: e.target.value })
                    }
                    className="w-5 h-5 rounded bg-transparent border-0 cursor-pointer"
                  />
                  <span className="font-mono text-[11px] text-slate-300">{clip.text.color}</span>
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-[11px] text-slate-400">Box Background</label>
                <div className="flex items-center gap-1 bg-[#0b0d10] border border-[#242a35] rounded px-2 h-8">
                  <input
                    type="color"
                    value={
                      clip.text.bgColor && clip.text.bgColor.startsWith('#')
                        ? clip.text.bgColor
                        : '#0b0d10'
                    }
                    onChange={(e) =>
                      updateTextOverlay(clip.id, { ...clip.text!, bgColor: e.target.value })
                    }
                    className="w-5 h-5 rounded bg-transparent border-0 cursor-pointer"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      updateTextOverlay(clip.id, {
                        ...clip.text!,
                        bgColor: clip.text!.bgColor ? null : 'rgba(11, 13, 16, 0.72)',
                      })
                    }
                    className="ml-auto text-[10px] text-slate-400 hover:text-white cursor-pointer"
                  >
                    {clip.text.bgColor ? 'Clear' : 'Add'}
                  </button>
                </div>
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-[11px] text-slate-400">Alignment</label>
              <div className="grid grid-cols-3 gap-1">
                {(
                  [
                    ['left', AlignLeft],
                    ['center', AlignCenter],
                    ['right', AlignRight],
                  ] as const
                ).map(([align, Icon]) => (
                  <button
                    key={align}
                    type="button"
                    onClick={() => updateTextOverlay(clip.id, { ...clip.text!, align })}
                    className={`py-1.5 rounded border flex items-center justify-center cursor-pointer ${
                      clip.text!.align === align
                        ? 'bg-[#6366f1]/25 border-[#6366f1] text-indigo-200'
                        : 'bg-[#181c24] border-[#242a35] text-slate-400 hover:text-white'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span className="text-slate-400">Pos X</span>
                  <span className="font-mono text-slate-300">{Math.round(clip.text.x * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0.05}
                  max={0.95}
                  step={0.01}
                  value={clip.text.x}
                  onChange={(e) =>
                    updateTextOverlay(clip.id, { ...clip.text!, x: parseFloat(e.target.value) })
                  }
                  className="w-full"
                />
              </div>
              <div className="space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span className="text-slate-400">Pos Y</span>
                  <span className="font-mono text-slate-300">{Math.round(clip.text.y * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0.05}
                  max={0.95}
                  step={0.01}
                  value={clip.text.y}
                  onChange={(e) =>
                    updateTextOverlay(clip.id, { ...clip.text!, y: parseFloat(e.target.value) })
                  }
                  className="w-full"
                />
              </div>
            </div>
          </div>
        )}

        {/* Audio Controls */}
        {isAudioCapable && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                <AudioWaveform className="w-3.5 h-3.5 text-emerald-400" />
                <span>Audio</span>
              </div>
              <button
                type="button"
                onClick={() =>
                  updateClipAudio(clip.id, { ...clip.audio, muted: !clip.audio.muted })
                }
                className={`px-2 py-0.5 rounded text-[11px] border flex items-center gap-1 cursor-pointer ${
                  clip.audio.muted
                    ? 'bg-rose-500/20 border-rose-500/50 text-rose-300'
                    : 'bg-[#181c24] border-[#242a35] text-slate-300 hover:text-white'
                }`}
              >
                {clip.audio.muted ? <VolumeX className="w-3 h-3" /> : <Volume2 className="w-3 h-3" />}
                <span>{clip.audio.muted ? 'Muted' : 'Active'}</span>
              </button>
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-xs">
                <span className="text-slate-400">Volume</span>
                <span className="font-mono text-emerald-400 tabular-nums">
                  {Math.round(clip.audio.volume * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={2}
                step={0.05}
                value={clip.audio.volume}
                onChange={(e) =>
                  updateClipAudio(clip.id, { ...clip.audio, volume: parseFloat(e.target.value) })
                }
                className="w-full"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="text-[11px] text-slate-400">Fade In (ms)</label>
                <input
                  type="number"
                  min={0}
                  max={10000}
                  step={100}
                  value={clip.audio.fadeInMs}
                  onChange={(e) =>
                    updateClipAudio(clip.id, {
                      ...clip.audio,
                      fadeInMs: Math.max(0, Number(e.target.value) || 0),
                    })
                  }
                  className="w-full h-8 rounded bg-[#0b0d10] border border-[#242a35] px-2 font-mono text-xs text-slate-200 focus:outline-none focus:border-[#38bdf8]"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-slate-400">Fade Out (ms)</label>
                <input
                  type="number"
                  min={0}
                  max={10000}
                  step={100}
                  value={clip.audio.fadeOutMs}
                  onChange={(e) =>
                    updateClipAudio(clip.id, {
                      ...clip.audio,
                      fadeOutMs: Math.max(0, Number(e.target.value) || 0),
                    })
                  }
                  className="w-full h-8 rounded bg-[#0b0d10] border border-[#242a35] px-2 font-mono text-xs text-slate-200 focus:outline-none focus:border-[#38bdf8]"
                />
              </div>
            </div>

            <div className="flex flex-col gap-2 pt-1">
              {selectedTrack.trackType === 'video' && (
                <button
                  type="button"
                  onClick={() => detachAudio(clip.id)}
                  className="w-full py-1.5 px-3 rounded bg-[#181c24] hover:bg-[#1f2530] border border-[#242a35] text-xs text-slate-200 flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                >
                  <Unlink className="w-3.5 h-3.5 text-[#38bdf8]" />
                  <span>Detach Audio</span>
                </button>
              )}

              <button
                type="button"
                disabled={isDetectingSilence || !clip.assetId}
                onClick={() => detectSilenceForClip(clip)}
                className="w-full py-1.5 px-3 rounded bg-[#38bdf8]/15 hover:bg-[#38bdf8]/25 disabled:opacity-40 border border-[#38bdf8]/40 text-xs text-[#38bdf8] font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>{isDetectingSilence ? 'Analyzing Audio…' : 'Detect Silence'}</span>
              </button>
            </div>

            {silences.length > 0 && (
              <div className="p-2.5 rounded-lg bg-[#0b0d10] border border-amber-500/30 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium text-amber-300">
                    {silences.length} Silent Region{silences.length === 1 ? '' : 's'}
                  </span>
                  <button
                    type="button"
                    onClick={() => autoCutSilencesForClip(clip)}
                    className="px-2 py-1 rounded bg-amber-500/20 hover:bg-amber-500/35 border border-amber-500/40 text-[11px] font-medium text-amber-200 flex items-center gap-1 cursor-pointer"
                  >
                    <Scissors className="w-3 h-3" />
                    <span>Auto-Cut Silences</span>
                  </button>
                </div>
                <div className="max-h-28 overflow-y-auto space-y-1">
                  {silences.map((seg, i) => (
                    <div
                      key={i}
                      className="flex justify-between font-mono text-[10px] text-slate-400 tabular-nums"
                    >
                      <span>
                        {formatDuration(seg.startMs)} → {formatDuration(seg.endMs)}
                      </span>
                      <span className="text-amber-400">{(seg.durationMs / 1000).toFixed(2)}s</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
};
