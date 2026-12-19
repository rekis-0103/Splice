import React from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  AudioWaveform,
  Diamond,
  RotateCcw,
  Scissors,
  Trash2,
  Unlink,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useEditorStore } from '../store/useEditorStore';
import { formatDuration, formatTimecode, getClipDurationMs } from '../utils/timecode';
import {
  type Clip,
  type EasingType,
  type KeyframeProperty,
  type Track,
  type TransitionType,
  defaultColorAdjust,
  defaultTransform,
} from '../types/splice';

export const Inspector: React.FC = () => {
  const project = useEditorStore((s) => s.project);
  const selectedClipId = useEditorStore((s) => s.selectedClipId);
  const detectedSilences = useEditorStore((s) => s.detectedSilences);
  const isDetectingSilence = useEditorStore((s) => s.isDetectingSilence);

  const setClipSpeed = useEditorStore((s) => s.setClipSpeed);
  const updateTextOverlay = useEditorStore((s) => s.updateTextOverlay);
  const updateClipAudio = useEditorStore((s) => s.updateClipAudio);
  const updateClipTransform = useEditorStore((s) => s.updateClipTransform);
  const updateClipColor = useEditorStore((s) => s.updateClipColor);
  const addTransition = useEditorStore((s) => s.addTransition);
  const removeTransition = useEditorStore((s) => s.removeTransition);
  const setKeyframe = useEditorStore((s) => s.setKeyframe);
  const deleteKeyframe = useEditorStore((s) => s.deleteKeyframe);
  const setPlayheadMs = useEditorStore((s) => s.setPlayheadMs);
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
      <aside
        aria-label="Inspector"
        className="w-72 shrink-0 bg-[#1B1B1E] border-l border-[#27272C] flex flex-col min-h-0"
      >
        <div className="h-8 shrink-0 px-3 bg-[#151517] border-b border-[#27272C] flex items-center">
          <h2 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#EAEAEF]">
            Inspector
          </h2>
        </div>

        <div className="px-3 py-2.5 border-b border-[#27272C]">
          <div className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[#8A8A94] mb-2">
            Project Properties
          </div>
          <dl className="divide-y divide-[#27272C] text-[11px]">
            <div className="py-1.5 flex items-center justify-between">
              <dt className="text-[#9E9EA8]">Resolution</dt>
              <dd className="font-mono text-[#EAEAEF] tabular-nums">
                {project.settings.width}×{project.settings.height}
              </dd>
            </div>
            <div className="py-1.5 flex items-center justify-between">
              <dt className="text-[#9E9EA8]">Frame Rate</dt>
              <dd className="font-mono text-[#EAEAEF] tabular-nums">{project.settings.fps} fps</dd>
            </div>
            <div className="py-1.5 flex items-center justify-between">
              <dt className="text-[#9E9EA8]">Audio Rate</dt>
              <dd className="font-mono text-[#EAEAEF] tabular-nums">
                {project.settings.sampleRate} Hz
              </dd>
            </div>
          </dl>
        </div>

        <div className="flex-1 flex items-center justify-center px-6 text-center">
          <p className="text-[11px] text-[#767680] leading-relaxed">
            Select a clip on the timeline to inspect timing, typography, or audio controls.
          </p>
        </div>
      </aside>
    );
  }

  const clip = selectedClip;
  const durationMs = getClipDurationMs(clip);
  const isTextClip = selectedTrack.trackType === 'text' || Boolean(clip.text);
  const isAudioCapable = selectedTrack.trackType === 'video' || selectedTrack.trackType === 'audio';
  const isVisualClip = selectedTrack.trackType === 'video' || isTextClip;
  const silences = clip.assetId ? detectedSilences[clip.assetId] ?? [] : [];
  const keyframes = clip.keyframes ?? [];
  const clipLocalMs = Math.max(0, Math.min(durationMs, project.playheadMs - clip.timelineStartMs));

  const hasKeyframeAtPlayhead = (prop: KeyframeProperty) =>
    keyframes.some((k) => k.property === prop && Math.abs(k.timeMs - clipLocalMs) <= 40);

  const toggleKeyframeAtPlayhead = (prop: KeyframeProperty, value: number) => {
    const existing = keyframes.find(
      (k) => k.property === prop && Math.abs(k.timeMs - clipLocalMs) <= 40
    );
    if (existing) {
      deleteKeyframe(clip.id, prop, existing.timeMs);
    } else {
      setKeyframe(clip.id, { timeMs: clipLocalMs, property: prop, value, easing: 'easeInOut' });
    }
  };

  const renderKfButton = (prop: KeyframeProperty, value: number, label: string) => {
    const active = hasKeyframeAtPlayhead(prop);
    return (
      <button
        type="button"
        onClick={() => toggleKeyframeAtPlayhead(prop, value)}
        title={active ? `Remove ${label} keyframe` : `Add ${label} keyframe at playhead`}
        aria-label={active ? `Remove ${label} keyframe` : `Add ${label} keyframe`}
        aria-pressed={active}
        className={`h-4 w-4 rounded-[2px] flex items-center justify-center transition-colors ${
          active ? 'text-[#4F8FF7]' : 'text-[#767680] hover:text-[#EAEAEF]'
        }`}
      >
        <Diamond className={`w-2.5 h-2.5 ${active ? 'fill-current' : ''}`} />
      </button>
    );
  };

  return (
    <aside
      aria-label="Clip Inspector"
      className="w-72 shrink-0 bg-[#1B1B1E] border-l border-[#27272C] flex flex-col min-h-0"
    >
      {/* Header */}
      <div className="h-8 shrink-0 px-3 bg-[#151517] border-b border-[#27272C] flex items-center justify-between gap-2">
        <h2 className="text-xs font-medium text-[#EAEAEF] truncate" title={clip.name}>
          {clip.name}
        </h2>
        <span className="px-1.5 py-0.5 rounded-[2px] bg-[#232327] text-[#9E9EA8] font-mono text-[10px] uppercase shrink-0">
          {selectedTrack.trackType}
        </span>
      </div>

      <div className="flex-1 overflow-y-auto divide-y divide-[#27272C]">
        {/* TIMING Section */}
        <section className="px-3 py-3 space-y-2.5">
          <h3 className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[#8A8A94]">
            Timing
          </h3>

          <div className="grid grid-cols-2 gap-1.5">
            <div className="bg-[#0E0E10] border border-[#27272C] rounded-[2px] px-2 py-1">
              <div className="text-[10px] text-[#767680]">Start</div>
              <div className="font-mono text-[11px] text-[#EAEAEF] tabular-nums">
                {formatTimecode(clip.timelineStartMs)}
              </div>
            </div>
            <div className="bg-[#0E0E10] border border-[#27272C] rounded-[2px] px-2 py-1">
              <div className="text-[10px] text-[#767680]">Duration</div>
              <div className="font-mono text-[11px] text-[#EAEAEF] tabular-nums">
                {formatDuration(durationMs)}
              </div>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px]">
              <label htmlFor="inspector-speed" className="text-[#9E9EA8]">
                Speed
              </label>
              <span className="font-mono text-[#EAEAEF] tabular-nums">
                {clip.speed.toFixed(2)}x
              </span>
            </div>
            <input
              id="inspector-speed"
              type="range"
              aria-label="Clip playback speed"
              min={0.25}
              max={4}
              step={0.05}
              value={clip.speed}
              onChange={(e) => setClipSpeed(clip.id, parseFloat(e.target.value))}
              className="w-full"
            />
            <div className="grid grid-cols-4 gap-0.5 bg-[#0E0E10] p-0.5 rounded-[3px] border border-[#27272C]">
              {[0.5, 1, 1.5, 2].map((spd) => {
                const active = Math.abs(clip.speed - spd) < 0.01;
                return (
                  <button
                    key={spd}
                    type="button"
                    onClick={() => setClipSpeed(clip.id, spd)}
                    className={`py-0.5 rounded-[2px] text-[10px] font-mono transition-colors ${
                      active
                        ? 'bg-[#2C2C31] text-[#EAEAEF]'
                        : 'text-[#8A8A94] hover:text-[#EAEAEF]'
                    }`}
                  >
                    {spd}x
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        {/* TEXT & SUBTITLES Section */}
        {isTextClip && clip.text && (
          <section className="px-3 py-3 space-y-2.5">
            <h3 className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[#8A8A94]">
              Text &amp; Subtitles
            </h3>

            <div className="space-y-1">
              <label htmlFor="inspector-text-content" className="text-[11px] text-[#9E9EA8]">
                Content
              </label>
              <textarea
                id="inspector-text-content"
                rows={3}
                value={clip.text.content}
                onChange={(e) =>
                  updateTextOverlay(clip.id, { ...clip.text!, content: e.target.value })
                }
                className="w-full rounded-[3px] bg-[#0E0E10] border border-[#27272C] focus:border-[#4F8FF7] p-2 text-xs text-[#EAEAEF] resize-none"
              />
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <div className="space-y-1">
                <label htmlFor="inspector-font" className="text-[11px] text-[#9E9EA8]">
                  Font
                </label>
                <select
                  id="inspector-font"
                  value={clip.text.fontFamily}
                  onChange={(e) =>
                    updateTextOverlay(clip.id, { ...clip.text!, fontFamily: e.target.value })
                  }
                  className="w-full h-7 rounded-[3px] bg-[#0E0E10] border border-[#27272C] px-1.5 text-[11px] text-[#EAEAEF]"
                >
                  <option value="Inter">Inter</option>
                  <option value="JetBrains Mono">JetBrains Mono</option>
                  <option value="Georgia">Georgia</option>
                  <option value="Arial">Arial</option>
                </select>
              </div>
              <div className="space-y-1">
                <label htmlFor="inspector-font-size" className="text-[11px] text-[#9E9EA8]">
                  Size (px)
                </label>
                <input
                  id="inspector-font-size"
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
                  className="w-full h-7 rounded-[3px] bg-[#0E0E10] border border-[#27272C] px-2 font-mono text-[11px] text-[#EAEAEF] tabular-nums"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <div className="space-y-1">
                <label htmlFor="inspector-text-color" className="text-[11px] text-[#9E9EA8]">
                  Text Color
                </label>
                <div className="flex items-center gap-1.5 bg-[#0E0E10] border border-[#27272C] rounded-[3px] px-1.5 h-7">
                  <input
                    id="inspector-text-color"
                    type="color"
                    aria-label="Text color"
                    value={clip.text.color.startsWith('#') ? clip.text.color : '#ffffff'}
                    onChange={(e) =>
                      updateTextOverlay(clip.id, { ...clip.text!, color: e.target.value })
                    }
                    className="w-4 h-4 rounded-[2px] bg-transparent border-0"
                  />
                  <span className="font-mono text-[10px] text-[#9E9EA8] truncate">
                    {clip.text.color}
                  </span>
                </div>
              </div>

              <div className="space-y-1">
                <label htmlFor="inspector-bg-color" className="text-[11px] text-[#9E9EA8]">
                  Background
                </label>
                <div className="flex items-center gap-1 bg-[#0E0E10] border border-[#27272C] rounded-[3px] px-1.5 h-7">
                  <input
                    id="inspector-bg-color"
                    type="color"
                    aria-label="Text background color"
                    value={
                      clip.text.bgColor && clip.text.bgColor.startsWith('#')
                        ? clip.text.bgColor
                        : '#0E0E10'
                    }
                    onChange={(e) =>
                      updateTextOverlay(clip.id, { ...clip.text!, bgColor: e.target.value })
                    }
                    className="w-4 h-4 rounded-[2px] bg-transparent border-0"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      updateTextOverlay(clip.id, {
                        ...clip.text!,
                        bgColor: clip.text!.bgColor ? null : 'rgba(14, 14, 16, 0.78)',
                      })
                    }
                    className="ml-auto text-[10px] text-[#9E9EA8] hover:text-[#EAEAEF]"
                  >
                    {clip.text.bgColor ? 'Clear' : 'Add'}
                  </button>
                </div>
              </div>
            </div>

            <div className="space-y-1">
              <span className="text-[11px] text-[#9E9EA8] block">Alignment</span>
              <div className="grid grid-cols-3 gap-0.5 bg-[#0E0E10] p-0.5 rounded-[3px] border border-[#27272C]">
                {(
                  [
                    ['left', AlignLeft, 'Align left'],
                    ['center', AlignCenter, 'Align center'],
                    ['right', AlignRight, 'Align right'],
                  ] as const
                ).map(([align, Icon, label]) => (
                  <button
                    key={align}
                    type="button"
                    aria-label={label}
                    aria-pressed={clip.text!.align === align}
                    onClick={() => updateTextOverlay(clip.id, { ...clip.text!, align })}
                    className={`py-1 rounded-[2px] flex items-center justify-center transition-colors ${
                      clip.text!.align === align
                        ? 'bg-[#2C2C31] text-[#EAEAEF]'
                        : 'text-[#8A8A94] hover:text-[#EAEAEF]'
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
                  <label htmlFor="inspector-pos-x" className="text-[#9E9EA8]">
                    Pos X
                  </label>
                  <span className="font-mono text-[#EAEAEF] tabular-nums">
                    {Math.round(clip.text.x * 100)}%
                  </span>
                </div>
                <input
                  id="inspector-pos-x"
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
                  <label htmlFor="inspector-pos-y" className="text-[#9E9EA8]">
                    Pos Y
                  </label>
                  <span className="font-mono text-[#EAEAEF] tabular-nums">
                    {Math.round(clip.text.y * 100)}%
                  </span>
                </div>
                <input
                  id="inspector-pos-y"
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
          </section>
        )}

        {/* AUDIO Section */}
        {isAudioCapable && (
          <section className="px-3 py-3 space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[#8A8A94]">
                Audio
              </h3>
              <button
                type="button"
                onClick={() =>
                  updateClipAudio(clip.id, { ...clip.audio, muted: !clip.audio.muted })
                }
                aria-pressed={clip.audio.muted}
                className={`h-6 px-2 rounded-[3px] text-[11px] border flex items-center gap-1 transition-colors ${
                  clip.audio.muted
                    ? 'bg-[#E5484D]/15 border-[#E5484D]/50 text-[#F08083]'
                    : 'bg-[#232327] border-[#36363D] text-[#9E9EA8] hover:text-[#EAEAEF]'
                }`}
              >
                {clip.audio.muted ? (
                  <VolumeX className="w-3 h-3" />
                ) : (
                  <Volume2 className="w-3 h-3" />
                )}
                <span>{clip.audio.muted ? 'Muted' : 'Active'}</span>
              </button>
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-[11px]">
                <label htmlFor="inspector-volume" className="text-[#9E9EA8]">
                  Volume
                </label>
                <span className="font-mono text-[#EAEAEF] tabular-nums">
                  {Math.round(clip.audio.volume * 100)}%
                </span>
              </div>
              <input
                id="inspector-volume"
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

            <div className="grid grid-cols-2 gap-1.5">
              <div className="space-y-1">
                <label htmlFor="inspector-fade-in" className="text-[11px] text-[#9E9EA8]">
                  Fade In (ms)
                </label>
                <input
                  id="inspector-fade-in"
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
                  className="w-full h-7 rounded-[3px] bg-[#0E0E10] border border-[#27272C] px-2 font-mono text-[11px] text-[#EAEAEF] tabular-nums"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="inspector-fade-out" className="text-[11px] text-[#9E9EA8]">
                  Fade Out (ms)
                </label>
                <input
                  id="inspector-fade-out"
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
                  className="w-full h-7 rounded-[3px] bg-[#0E0E10] border border-[#27272C] px-2 font-mono text-[11px] text-[#EAEAEF] tabular-nums"
                />
              </div>
            </div>

            <div className="flex flex-col gap-1.5 pt-1">
              {selectedTrack.trackType === 'video' && (
                <button
                  type="button"
                  onClick={() => detachAudio(clip.id)}
                  className="w-full h-7 px-2.5 rounded-[3px] bg-[#232327] hover:bg-[#2C2C31] border border-[#36363D] text-[11px] text-[#EAEAEF] flex items-center justify-center gap-1.5 transition-colors"
                >
                  <Unlink className="w-3.5 h-3.5 text-[#9E9EA8]" />
                  <span>Detach Audio</span>
                </button>
              )}

              <button
                type="button"
                disabled={isDetectingSilence || !clip.assetId}
                onClick={() => detectSilenceForClip(clip)}
                className="w-full h-7 px-2.5 rounded-[3px] bg-[#232327] hover:bg-[#2C2C31] disabled:opacity-40 border border-[#36363D] text-[11px] text-[#EAEAEF] font-medium flex items-center justify-center gap-1.5 transition-colors"
              >
                <AudioWaveform className="w-3.5 h-3.5 text-[#9E9EA8]" />
                <span>{isDetectingSilence ? 'Analyzing Audio...' : 'Detect Silence'}</span>
              </button>
            </div>

            {silences.length > 0 && (
              <div className="p-2 rounded-[3px] bg-[#0E0E10] border border-[#27272C] space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-[#EAB656] tabular-nums">
                    {silences.length} Silent Region{silences.length === 1 ? '' : 's'}
                  </span>
                  <button
                    type="button"
                    onClick={() => autoCutSilencesForClip(clip)}
                    className="h-6 px-2 rounded-[3px] bg-[#D99B26]/15 hover:bg-[#D99B26]/25 border border-[#D99B26]/40 text-[11px] font-medium text-[#EAB656] flex items-center gap-1 transition-colors"
                  >
                    <Scissors className="w-3 h-3" />
                    <span>Auto-Cut Silences</span>
                  </button>
                </div>
                <div className="max-h-28 overflow-y-auto divide-y divide-[#27272C]/60">
                  {silences.map((seg, i) => (
                    <div
                      key={i}
                      className="py-1 flex justify-between font-mono text-[10px] text-[#9E9EA8] tabular-nums"
                    >
                      <span>
                        {formatDuration(seg.startMs)} → {formatDuration(seg.endMs)}
                      </span>
                      <span className="text-[#EAB656]">{(seg.durationMs / 1000).toFixed(2)}s</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>
        )}

        {/* TRANSFORM Section */}
        {isVisualClip && (
          <section className="px-3 py-3 space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[#8A8A94]">
                Transform
              </h3>
              <button
                type="button"
                onClick={() => updateClipTransform(clip.id, defaultTransform())}
                title="Reset Transform"
                aria-label="Reset Transform"
                className="h-5 px-1.5 rounded-[2px] hover:bg-[#232327] text-[10px] text-[#8A8A94] hover:text-[#EAEAEF] flex items-center gap-1"
              >
                <RotateCcw className="w-2.5 h-2.5" />
                <span>Reset</span>
              </button>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <label htmlFor="inspector-tx" className="text-[#9E9EA8]">
                    Pos X
                  </label>
                  {renderKfButton('x', clip.transform.x, 'Position X')}
                </div>
                <input
                  id="inspector-tx"
                  type="number"
                  value={Math.round(clip.transform.x)}
                  onChange={(e) =>
                    updateClipTransform(clip.id, {
                      ...clip.transform,
                      x: Number(e.target.value) || 0,
                    })
                  }
                  className="w-full h-7 rounded-[3px] bg-[#0E0E10] border border-[#27272C] px-2 font-mono text-[11px] text-[#EAEAEF] tabular-nums"
                />
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <label htmlFor="inspector-ty" className="text-[#9E9EA8]">
                    Pos Y
                  </label>
                  {renderKfButton('y', clip.transform.y, 'Position Y')}
                </div>
                <input
                  id="inspector-ty"
                  type="number"
                  value={Math.round(clip.transform.y)}
                  onChange={(e) =>
                    updateClipTransform(clip.id, {
                      ...clip.transform,
                      y: Number(e.target.value) || 0,
                    })
                  }
                  className="w-full h-7 rounded-[3px] bg-[#0E0E10] border border-[#27272C] px-2 font-mono text-[11px] text-[#EAEAEF] tabular-nums"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <label htmlFor="inspector-sx" className="text-[#9E9EA8]">
                    Scale X
                  </label>
                  <div className="flex items-center gap-1">
                    <span className="font-mono text-[10px] text-[#EAEAEF] tabular-nums">
                      {Math.round(clip.transform.scaleX * 100)}%
                    </span>
                    {renderKfButton('scaleX', clip.transform.scaleX, 'Scale X')}
                  </div>
                </div>
                <input
                  id="inspector-sx"
                  type="range"
                  min={0.1}
                  max={3}
                  step={0.05}
                  value={clip.transform.scaleX}
                  onChange={(e) =>
                    updateClipTransform(clip.id, {
                      ...clip.transform,
                      scaleX: parseFloat(e.target.value),
                    })
                  }
                  className="w-full"
                />
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <label htmlFor="inspector-sy" className="text-[#9E9EA8]">
                    Scale Y
                  </label>
                  <div className="flex items-center gap-1">
                    <span className="font-mono text-[10px] text-[#EAEAEF] tabular-nums">
                      {Math.round(clip.transform.scaleY * 100)}%
                    </span>
                    {renderKfButton('scaleY', clip.transform.scaleY, 'Scale Y')}
                  </div>
                </div>
                <input
                  id="inspector-sy"
                  type="range"
                  min={0.1}
                  max={3}
                  step={0.05}
                  value={clip.transform.scaleY}
                  onChange={(e) =>
                    updateClipTransform(clip.id, {
                      ...clip.transform,
                      scaleY: parseFloat(e.target.value),
                    })
                  }
                  className="w-full"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <label htmlFor="inspector-rot" className="text-[#9E9EA8]">
                    Rotation
                  </label>
                  <div className="flex items-center gap-1">
                    <span className="font-mono text-[10px] text-[#EAEAEF] tabular-nums">
                      {Math.round(clip.transform.rotation)}°
                    </span>
                    {renderKfButton('rotation', clip.transform.rotation, 'Rotation')}
                  </div>
                </div>
                <input
                  id="inspector-rot"
                  type="range"
                  min={-180}
                  max={180}
                  step={1}
                  value={clip.transform.rotation}
                  onChange={(e) =>
                    updateClipTransform(clip.id, {
                      ...clip.transform,
                      rotation: parseFloat(e.target.value),
                    })
                  }
                  className="w-full"
                />
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <label htmlFor="inspector-opacity" className="text-[#9E9EA8]">
                    Opacity
                  </label>
                  <div className="flex items-center gap-1">
                    <span className="font-mono text-[10px] text-[#EAEAEF] tabular-nums">
                      {Math.round(clip.transform.opacity * 100)}%
                    </span>
                    {renderKfButton('opacity', clip.transform.opacity, 'Opacity')}
                  </div>
                </div>
                <input
                  id="inspector-opacity"
                  type="range"
                  min={0}
                  max={1}
                  step={0.02}
                  value={clip.transform.opacity}
                  onChange={(e) =>
                    updateClipTransform(clip.id, {
                      ...clip.transform,
                      opacity: parseFloat(e.target.value),
                    })
                  }
                  className="w-full"
                />
              </div>
            </div>
          </section>
        )}

        {/* COLOR Section */}
        {selectedTrack.trackType === 'video' && (
          <section className="px-3 py-3 space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[#8A8A94]">
                Color
              </h3>
              <button
                type="button"
                onClick={() => updateClipColor(clip.id, defaultColorAdjust())}
                title="Reset Color"
                aria-label="Reset Color"
                className="h-5 px-1.5 rounded-[2px] hover:bg-[#232327] text-[10px] text-[#8A8A94] hover:text-[#EAEAEF] flex items-center gap-1"
              >
                <RotateCcw className="w-2.5 h-2.5" />
                <span>Reset</span>
              </button>
            </div>

            {(
              [
                ['brightness', 'Brightness', clip.color.brightness],
                ['contrast', 'Contrast', clip.color.contrast],
                ['saturation', 'Saturation', clip.color.saturation],
              ] as const
            ).map(([prop, label, val]) => (
              <div key={prop} className="space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <label htmlFor={`inspector-${prop}`} className="text-[#9E9EA8]">
                    {label}
                  </label>
                  <div className="flex items-center gap-1">
                    <span className="font-mono text-[10px] text-[#EAEAEF] tabular-nums">
                      {Math.round(val * 100)}%
                    </span>
                    {renderKfButton(prop, val, label)}
                  </div>
                </div>
                <input
                  id={`inspector-${prop}`}
                  type="range"
                  min={0}
                  max={2}
                  step={0.05}
                  value={val}
                  onChange={(e) =>
                    updateClipColor(clip.id, {
                      ...clip.color,
                      [prop]: parseFloat(e.target.value),
                    })
                  }
                  className="w-full"
                />
              </div>
            ))}
          </section>
        )}

        {/* TRANSITIONS Section */}
        {isVisualClip && (
          <section className="px-3 py-3 space-y-2.5">
            <h3 className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[#8A8A94]">
              Transitions
            </h3>

            {(
              [
                ['in', 'Transition In', clip.transitionIn ?? null],
                ['out', 'Transition Out', clip.transitionOut ?? null],
              ] as const
            ).map(([pos, label, tr]) => (
              <div key={pos} className="grid grid-cols-[1fr_72px] gap-1.5 items-end">
                <div className="space-y-1">
                  <label htmlFor={`inspector-tr-${pos}`} className="text-[11px] text-[#9E9EA8]">
                    {label}
                  </label>
                  <select
                    id={`inspector-tr-${pos}`}
                    value={tr?.transitionType ?? 'none'}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val === 'none') {
                        removeTransition(clip.id, pos);
                      } else {
                        addTransition(
                          clip.id,
                          pos,
                          val as TransitionType,
                          tr?.durationMs ?? 500
                        );
                      }
                    }}
                    className="w-full h-7 rounded-[3px] bg-[#0E0E10] border border-[#27272C] px-1.5 text-[11px] text-[#EAEAEF]"
                  >
                    <option value="none">None</option>
                    <option value="crossfade">Crossfade</option>
                    <option value="dissolve">Dissolve</option>
                    <option value="wipeLeft">Wipe Left</option>
                    <option value="wipeRight">Wipe Right</option>
                    <option value="slideLeft">Slide Left</option>
                    <option value="slideRight">Slide Right</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor={`inspector-tr-dur-${pos}`}
                    className="text-[10px] text-[#767680]"
                  >
                    ms
                  </label>
                  <input
                    id={`inspector-tr-dur-${pos}`}
                    type="number"
                    disabled={!tr}
                    min={100}
                    max={5000}
                    step={50}
                    value={tr?.durationMs ?? 500}
                    onChange={(e) => {
                      if (!tr) return;
                      addTransition(
                        clip.id,
                        pos,
                        tr.transitionType,
                        Math.max(100, Number(e.target.value) || 500)
                      );
                    }}
                    className="w-full h-7 rounded-[3px] bg-[#0E0E10] border border-[#27272C] disabled:opacity-40 px-1.5 font-mono text-[11px] text-[#EAEAEF] tabular-nums"
                  />
                </div>
              </div>
            ))}
          </section>
        )}

        {/* KEYFRAMES Section */}
        {keyframes.length > 0 && (
          <section className="px-3 py-3 space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[#8A8A94]">
                Keyframes ({keyframes.length})
              </h3>
            </div>
            <div className="divide-y divide-[#27272C] border border-[#27272C] rounded-[3px] bg-[#0E0E10]">
              {keyframes.map((kf, idx) => (
                <div
                  key={`${kf.property}-${kf.timeMs}-${idx}`}
                  className="px-2 py-1.5 flex items-center justify-between gap-1.5 text-[10px]"
                >
                  <button
                    type="button"
                    onClick={() => setPlayheadMs(clip.timelineStartMs + kf.timeMs, true)}
                    title="Jump playhead to keyframe"
                    className="text-left min-w-0 hover:text-[#4F8FF7] transition-colors"
                  >
                    <span className="font-mono text-[#EAEAEF]">{kf.property}</span>
                    <span className="font-mono text-[#8A8A94] ml-1.5 tabular-nums">
                      @{formatDuration(kf.timeMs)}
                    </span>
                  </button>

                  <div className="flex items-center gap-1 shrink-0">
                    <select
                      aria-label={`Easing for ${kf.property} keyframe`}
                      value={kf.easing}
                      onChange={(e) =>
                        setKeyframe(clip.id, {
                          ...kf,
                          easing: e.target.value as EasingType,
                        })
                      }
                      className="h-5 rounded-[2px] bg-[#1B1B1E] border border-[#27272C] px-1 text-[10px] text-[#9E9EA8]"
                    >
                      <option value="linear">Linear</option>
                      <option value="easeIn">Ease In</option>
                      <option value="easeOut">Ease Out</option>
                      <option value="easeInOut">Ease In-Out</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => deleteKeyframe(clip.id, kf.property, kf.timeMs)}
                      aria-label={`Delete ${kf.property} keyframe`}
                      className="h-5 w-5 rounded-[2px] hover:bg-[#232327] text-[#767680] hover:text-[#E5484D] flex items-center justify-center"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
    </aside>
  );
};
